const express = require('express');
const router = express.Router();
const db = require('../db');
const auth = require('../middleware/auth');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const { getRateLimitKey } = require('../utils/clientIp');

const uploadRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: req => getRateLimitKey(req),
    validate: { keyGeneratorIpFallback: false }
});

const uploadBackground = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024, fields: 1, fieldSize: 64 * 1024, files: 1, parts: 3 },
}).single('background');

function isWebp(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 20 || buffer.length > 2 * 1024 * 1024) return false;
    if (buffer.toString('latin1', 0, 4) !== 'RIFF') return false;
    if (buffer.readUInt32LE(4) + 8 !== buffer.length) return false;
    if (buffer.toString('latin1', 8, 12) !== 'WEBP') return false;

    let offset = 12;
    let hasImageChunk = false;
    while (offset + 8 <= buffer.length) {
        const chunkType = buffer.toString('latin1', offset, offset + 4);
        const chunkSize = buffer.readUInt32LE(offset + 4);
        const dataStart = offset + 8;
        if (chunkSize > buffer.length - dataStart) return false;
        if (chunkType === 'VP8 ' || chunkType === 'VP8L' || chunkType === 'VP8X') hasImageChunk = true;
        offset = dataStart + chunkSize + (chunkSize % 2);
    }
    return hasImageChunk && offset === buffer.length;
}

const MAX_CONCURRENT_UPLOADS = 8;
const MAX_CONCURRENT_UPLOADS_PER_USER = 1;
let activeUploads = 0;
const activeUploadsByUser = new Map();
function limitConcurrentUploads(req, res, next) {
    if (!req.is('multipart/form-data')) return next();
    const userId = req.user?.id;
    if (!userId) return next();
    const userUploads = activeUploadsByUser.get(userId) || 0;
    if (activeUploads >= MAX_CONCURRENT_UPLOADS || userUploads >= MAX_CONCURRENT_UPLOADS_PER_USER) {
        res.set('Retry-After', '5');
        return res.status(503).json({ error: 'Too many background uploads in progress. Please try again shortly.' });
    }
    activeUploads++;
    activeUploadsByUser.set(userId, userUploads + 1);
    let released = false;
    let deadline;
    const release = () => {
        if (released) return;
        released = true;
        clearTimeout(deadline);
        activeUploads--;
        const remaining = (activeUploadsByUser.get(userId) || 1) - 1;
        if (remaining > 0) {
            activeUploadsByUser.set(userId, remaining);
        } else {
            activeUploadsByUser.delete(userId);
        }
    };
    deadline = setTimeout(() => {
        release();
        req.destroy();
    }, 30 * 1000);
    deadline.unref?.();
    res.on('finish', release);
    res.on('close', release);
    next();
}

function parseProfileUpload(req, res, next) {
    if (!req.is('multipart/form-data')) return next();
    uploadBackground(req, res, error => {
        if (error) return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: 'Invalid background upload. The maximum size is 2 MB.' });
        try {
            const profile = JSON.parse(req.body.profile);
            if (!profile || profile.background_type !== 'upload' || req.file?.mimetype !== 'image/webp' || !isWebp(req.file.buffer)) {
                return res.status(400).json({ error: 'Choose a valid background image.' });
            }
            req.body = profile;
        } catch {
            return res.status(400).json({ error: 'Invalid profile data.' });
        }
        next();
    });
}

async function sendBackground(res, query, value) {
    res.set('Cache-Control', 'private, no-store');
    try {
        const result = await db.query(query, [value]);
        const stored = result.rows[0]?.background_value;
        const image = stored ? Buffer.from(stored, 'base64') : null;
        if (!isWebp(image)) return res.status(404).json({ error: 'Background not found' });
        res.set('X-Content-Type-Options', 'nosniff');
        res.type('image/webp').send(image);
    } catch (error) {
        console.error('[LINKTREE] Could not load background:', error.message);
        res.status(500).json({ error: 'Could not load background' });
    }
}

router.get('/linktree/profile/background', auth, (req, res) =>
    sendBackground(res, "SELECT background_value FROM linktree_profiles WHERE user_id = $1 AND background_type = 'upload'", req.user.id)
);

router.get('/linktree/page/:username/background', (req, res) =>
    sendBackground(res, "SELECT background_value FROM linktree_profiles WHERE username = $1 AND background_type = 'upload' AND is_active = true AND archived_at IS NULL",
        req.params.username.toLowerCase())
);

async function checkPremium(userId) {
    try {
        const result = await db.query(
            'SELECT active, expires_at FROM premium_users WHERE user_id = $1',
            [userId]
        );
        if (result.rows.length === 0) return false;
        const p = result.rows[0];
        if (!p.active) return false;
        if (p.expires_at && new Date(p.expires_at) < new Date()) return false;
        return true;
    } catch {
        return false;
    }
}

async function requirePremiumUpload(req, res, next) {
    if (!req.is('multipart/form-data')) return next();
    if (!(await checkPremium(req.user.id))) {
        return res.status(403).json({ error: 'Premium required to upload a background image.' });
    }
    next();
}

router.get('/linktree/profile', auth, async (req, res) => {
    try {
        const result = await db.query(
            `SELECT id, user_id, username, display_name, bio, background_type,
                    CASE WHEN background_type = 'upload' THEN NULL ELSE background_value END AS background_value, text_color, accent_color, button_style,
                    is_premium, is_active, show_online_status, archived_at, created_at, updated_at
             FROM linktree_profiles WHERE user_id = $1`,
            [req.user.id]
        );
        if (result.rows.length === 0) {
            return res.json({ profile: null, links: [], hobbies: [] });
        }
        const profile = result.rows[0];
        const linksResult = await db.query(
            'SELECT id, label, url, icon, sort_order FROM linktree_links WHERE profile_id = $1 ORDER BY sort_order',
            [profile.id]
        );
        const hobbiesResult = await db.query(
            'SELECT id, hobby, sort_order FROM linktree_hobbies WHERE profile_id = $1 ORDER BY sort_order',
            [profile.id]
        );
        if (profile.background_type === 'upload') profile.background_value = '/api/linktree/profile/background';
        res.json({ profile, links: linksResult.rows, hobbies: hobbiesResult.rows });
    } catch (err) {
        console.error('[LINKTREE] Get profile failed:', err.message);
        res.status(500).json({ error: 'Failed to fetch profile' });
    }
});

router.post('/linktree/profile/settings', auth, async (req, res) => {
    const showOnline = req.body?.show_online_status;
    if (typeof showOnline !== 'boolean') {
        return res.status(400).json({ error: 'Online status preference must be a boolean' });
    }
    try {
        const result = await db.query(
            'UPDATE linktree_profiles SET show_online_status = $1, updated_at = NOW() WHERE user_id = $2 RETURNING show_online_status',
            [showOnline, req.user.id]
        );
        if (!result.rowCount) return res.status(404).json({ error: 'Save your Linktree before changing its settings.' });
        res.json(result.rows[0]);
    } catch (error) {
        console.error('[LINKTREE] Settings update failed:', error.message);
        res.status(500).json({ error: 'Failed to update Linktree settings' });
    }
});

router.post('/linktree/profile', auth, requirePremiumUpload, uploadRateLimiter, limitConcurrentUploads, parseProfileUpload, async (req, res) => {
    let client;
    let committed = false;
    try {
        const { display_name, bio, background_type, background_value,
                text_color, accent_color, button_style, links, hobbies, show_online_status } = req.body || {};
        if (show_online_status !== undefined && typeof show_online_status !== 'boolean') {
            return res.status(400).json({ error: 'Online status preference must be a boolean' });
        }
        const username = (req.user.username || '').toLowerCase();
        if (username.length < 2) return res.status(400).json({ error: 'Invalid Discord username' });

        const submittedLinks = Array.isArray(links) ? links.slice(0, 20) : null;
        const submittedHobbies = Array.isArray(hobbies) ? hobbies.slice(0, 20).filter(Boolean) : null;
        for (const link of submittedLinks || []) {
            if (!link || typeof link.label !== 'string' || !link.label.trim() || link.label.length > 100 || typeof link.url !== 'string' || !/^https?:\/\//i.test(link.url)) {
                return res.status(400).json({ error: 'Each link needs a label of up to 100 characters and a web URL.' });
            }
            if (link.icon && (typeof link.icon !== 'string' || link.icon.length > 50 || !/^https?:\/\//i.test(link.icon))) {
                return res.status(400).json({ error: 'Invalid icon URL' });
            }
        }
        if (submittedHobbies?.some(hobby => typeof hobby !== 'string' || hobby.length > 50)) {
            return res.status(400).json({ error: 'Each hobby can be up to 50 characters.' });
        }

        const isPremium = await checkPremium(req.user.id);
        const backgroundType = background_type || 'color';
        const uploading = backgroundType === 'upload';
        const savedBackground = uploading ? (req.file?.buffer.toString('base64') || null) : (background_value || '#0d1117');
        const values = [username, display_name || null, bio || null, backgroundType, savedBackground,
                        text_color || '#ffffff', accent_color || '#5865F2', button_style || 'rounded', isPremium];

        client = await db.getClient();
        await client.query('BEGIN');
        const existing = (await client.query(
            'SELECT id, background_type FROM linktree_profiles WHERE user_id = $1 FOR UPDATE', [req.user.id]
        )).rows[0];
        if (uploading && !savedBackground && existing?.background_type !== 'upload') {
            return res.status(400).json({ error: 'Choose a background image.' });
        }

        let profileId;
        if (existing) {
            profileId = existing.id;
            await client.query(
                `UPDATE linktree_profiles SET username = $1, display_name = $2, bio = $3,
                 background_type = $4::varchar, background_value = CASE
                     WHEN $4::varchar = 'upload' AND $5::text IS NULL THEN background_value ELSE $5::text END,
                 text_color = $6, accent_color = $7, button_style = $8, is_premium = $9,
                 show_online_status = COALESCE($11::boolean, show_online_status),
                 archived_at = CASE WHEN $9 THEN NULL ELSE archived_at END, updated_at = NOW()
                 WHERE id = $10`,
                [...values, profileId, show_online_status ?? null]
            );
        } else {
            if (!isPremium) return res.status(403).json({ error: 'Premium required to create a Linktree profile' });

            const inserted = await client.query(
                `INSERT INTO linktree_profiles (username, display_name, bio, background_type, background_value,
                  text_color, accent_color, button_style, is_premium, user_id, show_online_status)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
                [...values, req.user.id, show_online_status === true]
            );
            profileId = inserted.rows[0].id;
        }

        if (submittedLinks) {
            await client.query('DELETE FROM linktree_links WHERE profile_id = $1', [profileId]);
            for (const [index, link] of submittedLinks.entries()) {
                await client.query(
                    'INSERT INTO linktree_links (profile_id, label, url, icon, sort_order) VALUES ($1, $2, $3, $4, $5)',
                    [profileId, link.label, link.url, link.icon || null, index]
                );
            }
        }

        if (submittedHobbies) {
            await client.query('DELETE FROM linktree_hobbies WHERE profile_id = $1', [profileId]);
            for (const [index, hobby] of submittedHobbies.entries()) {
                await client.query(
                    'INSERT INTO linktree_hobbies (profile_id, hobby, sort_order) VALUES ($1, $2, $3)',
                    [profileId, hobby, index]
                );
            }
        }
        await client.query('COMMIT');
        committed = true;
        res.json({ success: true, profileId, username });
    } catch (error) {
        console.error('[LINKTREE] Save profile failed:', error.message);
        if (error.code === '23505') return res.status(409).json({ error: 'A profile with this username already exists' });
        res.status(500).json({ error: 'Failed to save profile' });
    } finally {
        if (client) {
            let rollbackError;
            if (!committed) {
                try {
                    await client.query('ROLLBACK');
                } catch (error) {
                    rollbackError = error;
                }
            }
            client.release(rollbackError);
        }
    }
});

router.get('/linktree/page/:username', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const username = req.params.username.toLowerCase();

        const result = await db.query(
            `SELECT id, user_id, username, display_name, bio, background_type,
                    CASE WHEN background_type = 'upload' THEN NULL ELSE background_value END AS background_value,
                    text_color, accent_color, button_style, is_premium, is_active,
                    archived_at, created_at, updated_at,
                    CASE WHEN show_online_status THEN (
                        SELECT status FROM presences
                        WHERE presences.user_id = linktree_profiles.user_id
                        ORDER BY presences.updated_at DESC NULLS LAST LIMIT 1
                    ) END AS online_status
             FROM linktree_profiles WHERE username = $1 AND is_active = true`,
            [username]
        );

        if (result.rows.length === 0 || result.rows[0].archived_at) {
            return res.status(404).json({ error: 'Not found' });
        }

        const profile = result.rows[0];

        const linksResult = await db.query(
            'SELECT label, url, icon FROM linktree_links WHERE profile_id = $1 ORDER BY sort_order',
            [profile.id]
        );
        const hobbiesResult = await db.query(
            'SELECT hobby FROM linktree_hobbies WHERE profile_id = $1 ORDER BY sort_order',
            [profile.id]
        );

        res.json({
            username: profile.username,
            user_id: profile.user_id,
            display_name: profile.display_name,
            bio: profile.bio,
            background_type: profile.background_type,
            background_value: profile.background_type === 'upload'
                ? '/api/linktree/page/' + encodeURIComponent(profile.username) + '/background'
                : profile.background_value,
            text_color: profile.text_color,
            accent_color: profile.accent_color,
            button_style: profile.button_style,
            ...(['online', 'idle', 'dnd', 'offline'].includes(profile.online_status)
                ? { online_status: profile.online_status } : {}),
            links: linksResult.rows,
            hobbies: hobbiesResult.rows.map(r => r.hobby)
        });
    } catch (err) {
        console.error('[LINKTREE] Get page failed:', err.message);
        res.status(500).json({ error: 'Failed to fetch profile' });
    }
});

router.post('/linktree/profile/activate', auth, async (req, res) => {
    try {
        const isPremium = await checkPremium(req.user.id);
        const result = await db.query(
            'SELECT id, is_active, archived_at FROM linktree_profiles WHERE user_id = $1',
            [req.user.id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'No profile exists. Create one first.' });
        }

        const profile = result.rows[0];

        if (!isPremium) {
            if (profile.is_active) {
                await db.query(
                    'UPDATE linktree_profiles SET is_active = false, archived_at = NOW(), updated_at = NOW() WHERE id = $1',
                    [profile.id]
                );
                return res.json({ active: false, message: 'Profile deactivated. Premium required to keep it active.' });
            }
            return res.status(403).json({ error: 'Premium required to activate a Linktree profile' });
        }

        const nowActive = !profile.is_active;
        await db.query(
            `UPDATE linktree_profiles SET is_active = $1, archived_at = CASE WHEN $1 THEN NULL ELSE archived_at END, updated_at = NOW() WHERE id = $2`,
            [nowActive, profile.id]
        );

        res.json({ active: nowActive });
    } catch (err) {
        console.error('[LINKTREE] Activate failed:', err.message);
        res.status(500).json({ error: 'Failed to toggle activation' });
    }
});

router.delete('/linktree/profile', auth, async (req, res) => {
    try {
        await db.query('DELETE FROM linktree_profiles WHERE user_id = $1', [req.user.id]);
        res.json({ success: true });
    } catch (err) {
        console.error('[LINKTREE] Delete failed:', err.message);
        res.status(500).json({ error: 'Failed to delete profile' });
    }
});

module.exports = router;