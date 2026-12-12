const express = require('express');
const axios = require('axios');
const router = express.Router();
const db = require('../db');
const { rateLimit } = require('express-rate-limit');
const { getRateLimitKey } = require('../utils/clientIp');
const { resolveSession, optionalAuth } = require('../middleware/auth');

const limiter = (limit) => rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: req => getRateLimitKey(req),
    validate: { keyGeneratorIpFallback: false }
});
const serverIconLimiter = limiter(20);
const usernameLimiter = limiter(10);

const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
const GUILD_ID = process.env.GUILD_ID || '1502369884322136326';
const UA = { 'User-Agent': 'Disc-Tools/1.0' };

function cdn(type, guildId, hash, size) {
    if (!hash) return null;
    const ext = hash.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/${type}/${guildId}/${hash}.${ext}?size=${size || 1024}`;
}
function guildPayload(guild, extra) {
    return Object.assign({
        id: guild.id,
        name: guild.name || null,
        description: guild.description || null,
        icon_url: cdn('icons', guild.id, guild.icon, 1024),
        banner_url: cdn('banners', guild.id, guild.banner, 2048),
        splash_url: cdn('splashes', guild.id, guild.splash, 2048),
        icon_animated: !!(guild.icon && guild.icon.startsWith('a_')),
        banner_animated: !!(guild.banner && guild.banner.startsWith('a_'))
    }, extra || {});
}
async function fetchInvite(code) {
    const r = await axios.get(
        `https://discord.com/api/v10/invites/${encodeURIComponent(code)}?with_counts=true`,
        { timeout: 10000, headers: UA }
    );
    return r.data;
}

// GET /api/server-icon/:input — invite code/link or guild ID, public data only.
router.get('/server-icon/:input', serverIconLimiter, async (req, res) => {
    try {
        let input = decodeURIComponent(req.params.input || '').trim();
        const linkMatch = input.match(/(?:discord(?:app)?\.com\/invite\/|discord\.gg\/)([A-Za-z0-9_-]+)/i);
        if (linkMatch) input = linkMatch[1];

        if (/^\d{17,20}$/.test(input)) {
            // Merge bot API (if our bot is a member) with public widget/invite
            // data — each source sometimes lacks banner/splash the other has.
            let guild = null, memberCount = null, widgetName = null;
            if (BOT_TOKEN) {
                try {
                    const r = await axios.get(`https://discord.com/api/v10/guilds/${input}?with_counts=true`, {
                        timeout: 10000,
                        headers: Object.assign({ Authorization: `Bot ${BOT_TOKEN}` }, UA)
                    });
                    guild = r.data;
                    memberCount = r.data.approximate_member_count != null ? r.data.approximate_member_count : null;
                } catch (e) { /* widget may still work */ }
            }
            try {
                const w = await axios.get(`https://discord.com/api/v10/guilds/${input}/widget.json`, { timeout: 10000, headers: UA });
                widgetName = w.data.name || null;
                const m = String(w.data.instant_invite || '').match(/(?:discord(?:app)?\.com\/invite\/|discord\.gg\/)([A-Za-z0-9_-]+)/i);
                if (m) {
                    const invite = await fetchInvite(m[1]);
                    if (invite.guild) {
                        guild = Object.assign({}, invite.guild, guild || {});
                        for (const k of ['icon', 'banner', 'splash', 'description', 'name']) {
                            if (!guild[k] && invite.guild[k]) guild[k] = invite.guild[k];
                        }
                        if (memberCount == null) memberCount = invite.approximate_member_count != null ? invite.approximate_member_count : null;
                    }
                }
            } catch (e) { /* bot data may be enough */ }
            if (guild) return res.json(guildPayload(guild, { member_count: memberCount }));
            if (widgetName) return res.json({ id: input, name: widgetName, icon_url: null, banner_url: null, splash_url: null, member_count: null });
            return res.status(404).json({ error: 'Server not found. Try an invite link instead — guild IDs only work if the server widget is enabled or our bot is a member.' });
        }

        if (!/^[A-Za-z0-9_-]{1,32}$/.test(input)) {
            return res.status(400).json({ error: 'Enter an invite link, invite code or server ID.' });
        }
        try {
            const invite = await fetchInvite(input);
            if (!invite.guild) return res.status(404).json({ error: 'Invite has no server attached.' });
            return res.json(guildPayload(invite.guild, {
                member_count: invite.approximate_member_count != null ? invite.approximate_member_count : null
            }));
        } catch (e) {
            const status = e.response ? e.response.status : 502;
            if (status === 404) return res.status(404).json({ error: 'Invite not found or expired.' });
            return res.status(502).json({ error: 'Failed to fetch invite.' });
        }
    } catch (err) {
        console.error('[SERVER-ICON] Error:', err.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

const RESERVED = new Set(['discord', 'everyone', 'here', 'system', 'clyde', 'admin', 'administrator', 'moderator', 'support', 'staff', 'official', 'nitro', 'wumpus', 'deleted_user']);

// Username checker is Premium-gated: login required, 2 free lookups total
// per account (tracked server-side, not per day), Premium unlimited.
const USERNAME_FREE_LIMIT = 2;
let usageTableReady = null;
function ensureUsageTable() {
    if (!usageTableReady) {
        usageTableReady = db.query(`
            CREATE TABLE IF NOT EXISTS username_check_usage (
                user_id VARCHAR(20) PRIMARY KEY,
                lookups_used INT NOT NULL DEFAULT 0,
                updated_at TIMESTAMP DEFAULT NOW()
            )
        `).catch(e => { usageTableReady = null; throw e; });
    }
    return usageTableReady;
}
async function isPremiumUser(userId) {
    const premium = await db.query(
        'SELECT 1 FROM premium_users WHERE user_id = $1 AND active = true AND (expires_at IS NULL OR expires_at > NOW())',
        [userId]
    );
    return premium.rows.length > 0;
}
async function freeUsed(userId) {
    const r = await db.query('SELECT lookups_used FROM username_check_usage WHERE user_id = $1', [userId]);
    return r.rows.length ? r.rows[0].lookups_used : 0;
}

// GET /api/username-check/eligibility — gate state for the frontend.
// Registered before /:username so "eligibility" is not treated as a name.
router.get('/username-check/eligibility', optionalAuth, async (req, res) => {
    try {
        if (!req.user) {
            return res.json({ isLoggedIn: false, isPremium: false, freeLimit: USERNAME_FREE_LIMIT, freeUsed: 0, freeRemaining: USERNAME_FREE_LIMIT, reason: 'login_required' });
        }
        await ensureUsageTable();
        const premium = await isPremiumUser(req.user.id);
        const used = premium ? 0 : await freeUsed(req.user.id);
        return res.json({
            isLoggedIn: true,
            isPremium: premium,
            freeLimit: USERNAME_FREE_LIMIT,
            freeUsed: used,
            freeRemaining: premium ? null : Math.max(0, USERNAME_FREE_LIMIT - used),
            reason: premium || used < USERNAME_FREE_LIMIT ? null : 'free_limit_reached'
        });
    } catch (err) {
        console.error('[USERNAME-CHECK-ELIGIBILITY] Error:', err.message);
        return res.status(503).json({ error: 'Eligibility check unavailable', code: 'ELIGIBILITY_UNAVAILABLE' });
    }
});

// GET /api/username-check/:username — format + indicative records check.
// Discord offers no public/bot availability endpoint; never claim certainty.
// Login required; non-Premium accounts get USERNAME_FREE_LIMIT lookups total.
router.get('/username-check/:username', usernameLimiter, async (req, res) => {
    const session = await resolveSession(req);
    if (!session.user) {
        return res.status(401).json({ error: 'Log in to use the Username Checker.', code: 'LOGIN_REQUIRED' });
    }
    const userId = session.user.id;
    const username = String(req.params.username || '').trim().replace(/^@/, '');

    // Invalid format / reserved names never burn a free lookup.
    if (username.length < 2 || username.length > 32) {
        return res.json({ username, status: 'invalid', message: 'Usernames must be 2–32 characters long.' });
    }
    if (!/^[a-z0-9_.]+$/.test(username)) {
        return res.json({ username, status: 'invalid', message: 'Only lowercase letters, numbers, underscores and dots are allowed.' });
    }
    if (username.startsWith('.') || username.endsWith('.') || username.includes('..')) {
        return res.json({ username, status: 'invalid', message: 'Usernames cannot start or end with a dot, or contain two dots in a row.' });
    }
    if (RESERVED.has(username)) {
        return res.json({ username, status: 'reserved', message: 'This name is reserved by Discord and cannot be claimed.' });
    }

    let premium = false;
    let claimed = false;
    let usedAfter = null;
    try {
        await ensureUsageTable();
        premium = await isPremiumUser(userId);
        if (!premium) {
            // Atomically claim one free lookup; no row back = limit reached.
            const claim = await db.query(
                `INSERT INTO username_check_usage (user_id, lookups_used) VALUES ($1, 1)
                 ON CONFLICT (user_id) DO UPDATE
                   SET lookups_used = username_check_usage.lookups_used + 1, updated_at = NOW()
                   WHERE username_check_usage.lookups_used < $2
                 RETURNING lookups_used`,
                [userId, USERNAME_FREE_LIMIT]
            );
            if (!claim.rows.length) {
                return res.status(403).json({
                    error: 'You have used your 2 free username lookups. Username Checker is unlimited with Disc-Tools Premium.',
                    code: 'FREE_LIMIT_REACHED',
                    freeLimit: USERNAME_FREE_LIMIT,
                    freeUsed: USERNAME_FREE_LIMIT,
                    freeRemaining: 0
                });
            }
            claimed = true;
            usedAfter = claim.rows[0].lookups_used;
        }
    } catch (err) {
        console.error('[USERNAME-CHECK] Gate check failed:', err.message);
        return res.status(503).json({ error: 'Username check unavailable right now.', code: 'GATE_UNAVAILABLE' });
    }

    const usage = premium
        ? { isPremium: true, freeLimit: USERNAME_FREE_LIMIT, freeRemaining: null }
        : { isPremium: false, freeLimit: USERNAME_FREE_LIMIT, freeUsed: usedAfter, freeRemaining: Math.max(0, USERNAME_FREE_LIMIT - usedAfter) };
    const out = (status, message) => res.json(Object.assign({ username, status, message }, usage));

    try {
        // Definitive: exact username present in our community guild (bot API).
        if (BOT_TOKEN) {
            try {
                const r = await axios.get(
                    `https://discord.com/api/v10/guilds/${GUILD_ID}/members/search?query=${encodeURIComponent(username)}&limit=10`,
                    { timeout: 8000, headers: Object.assign({ Authorization: `Bot ${BOT_TOKEN}` }, UA) }
                );
                const exact = Array.isArray(r.data) && r.data.some(m => m.user && m.user.username === username);
                if (exact) return out('taken', 'A member of our community server uses this exact username, so it is taken.');
            } catch (e) { /* indicative only below */ }
        }

        // Indicative: tracked username history — latest change for a user landed on this name.
        try {
            const seen = await db.query(
                `SELECT user_id FROM username_history
                 WHERE LOWER(new_username) = $1
                 ORDER BY changed_at DESC LIMIT 1`,
                [username]
            );
            if (seen.rows.length) {
                const latest = await db.query(
                    `SELECT new_username FROM username_history WHERE user_id = $1 ORDER BY changed_at DESC LIMIT 1`,
                    [seen.rows[0].user_id]
                );
                if (latest.rows.length && String(latest.rows[0].new_username).toLowerCase() === username) {
                    return out('likely_taken', 'Our tracked records show an account using this username. It is probably taken, but only Discord can confirm.');
                }
            }
        } catch (e) {
            console.error('[USERNAME-CHECK] History query failed:', e.message);
        }

        return out('unknown', 'Valid format, and no sign of it in our records — it might be available. Only Discord can confirm: try it in Settings → My Account.');
    } catch (err) {
        // Refund the claimed free lookup if the check itself blew up.
        if (claimed) {
            try {
                await db.query(
                    'UPDATE username_check_usage SET lookups_used = GREATEST(lookups_used - 1, 0), updated_at = NOW() WHERE user_id = $1',
                    [userId]
                );
            } catch (e) { /* best effort */ }
        }
        console.error('[USERNAME-CHECK] Error:', err.message);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
});

module.exports = router;
