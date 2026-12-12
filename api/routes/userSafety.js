const express = require('express');
const router = express.Router();
const db = require('../db');
const authMiddleware = require('../middleware/auth');

const TEAM_ROLES = [
    '1503064097040629891',
    '1503064197704061109',
    '1548803044643176488',
    '1503064289915965621',
    '1503064343837937795',
    '1503064391564791899',
    '1503064448267718760',
    '1503064501573124276',
    '1503064547966058626'
];

const CATEGORIES = {
    swatting: 'Swatter',
    doxxing: 'Doxxer',
    ddos: 'DDoSer',
    sexual_offenses: 'Sexual Offender',
    harassment: 'Harassment',
    scam: 'Scammer',
    other: 'Safety Risk'
};

async function isTeamMember(userId) {
    const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
    const GUILD_ID = process.env.GUILD_ID || '1502369884322136326';
    if (!BOT_TOKEN || !userId) return false;
    const { discordFetch } = require('../utils/discord');
    try {
        const member = await discordFetch(
            `https://discord.com/api/v10/guilds/${GUILD_ID}/members/${userId}`,
            BOT_TOKEN,
            'Bot '
        );
        return (member.roles || []).some(roleId => TEAM_ROLES.includes(roleId));
    } catch {
        return false;
    }
}

(async () => {
    try {
        await db.query(`
            CREATE TABLE IF NOT EXISTS user_safety_flags (
                id SERIAL PRIMARY KEY,
                target_user_id VARCHAR(20) NOT NULL,
                category VARCHAR(32) NOT NULL,
                note TEXT,
                evidence_url TEXT,
                created_by VARCHAR(20) NOT NULL,
                created_at TIMESTAMP DEFAULT NOW(),
                resolved_at TIMESTAMP,
                resolved_by VARCHAR(20)
            )
        `);
        await db.query(`
            CREATE INDEX IF NOT EXISTS idx_user_safety_flags_target
            ON user_safety_flags(target_user_id, resolved_at)
        `);
        await db.query(`
            WITH ranked AS (
                SELECT id,
                       ROW_NUMBER() OVER (
                           PARTITION BY target_user_id, category
                           ORDER BY created_at DESC, id DESC
                       ) AS rn
                FROM user_safety_flags
                WHERE resolved_at IS NULL
            )
            UPDATE user_safety_flags flags
            SET resolved_at = COALESCE(flags.resolved_at, NOW()),
                resolved_by = COALESCE(flags.resolved_by, 'system')
            FROM ranked
            WHERE flags.id = ranked.id AND ranked.rn > 1
        `);
        await db.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS uq_user_safety_flags_active_category
            ON user_safety_flags(target_user_id, category)
            WHERE resolved_at IS NULL
        `);
        await db.query(`
            CREATE TABLE IF NOT EXISTS compromised_users (
                user_id VARCHAR(20) PRIMARY KEY,
                compromised_at TIMESTAMPTZ NOT NULL,
                has_time BOOLEAN NOT NULL DEFAULT TRUE,
                marked_by VARCHAR(20) NOT NULL,
                marked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `);
    } catch (error) {
        console.error('[USER-SAFETY] Table init failed:', error.message);
    }
})();

router.get('/user-safety/team/status', authMiddleware, async (req, res) => {
    res.json({ authorized: await isTeamMember(req.user.id) });
});

router.get('/user-safety/:id', async (req, res) => {
    const targetUserId = req.params.id;
    if (!/^\d{17,20}$/.test(targetUserId)) {
        return res.status(400).json({ error: 'Invalid User ID' });
    }
    try {
        const result = await db.query(`
            SELECT category, created_at
            FROM user_safety_flags
            WHERE target_user_id = $1 AND resolved_at IS NULL
            ORDER BY created_at DESC
        `, [targetUserId]);
        let compromised = null;
        try {
            const compromisedResult = await db.query(`
                SELECT compromised_at, has_time
                FROM compromised_users
                WHERE user_id = $1
            `, [targetUserId]);
            if (compromisedResult.rows.length > 0) {
                compromised = {
                    compromisedAt: compromisedResult.rows[0].compromised_at,
                    hasTime: compromisedResult.rows[0].has_time !== false
                };
            }
        } catch (compromisedError) {
            console.error('[USER-SAFETY] Compromised lookup failed:', compromisedError.message);
        }
        res.json({
            marked: result.rows.length > 0,
            flags: result.rows.map(row => ({
                category: row.category,
                label: CATEGORIES[row.category] || CATEGORIES.other,
                createdAt: row.created_at
            })),
            compromised
        });
    } catch (error) {
        console.error('[USER-SAFETY] Lookup failed:', error.message);
        res.status(500).json({ error: 'Failed to load safety flags' });
    }
});

router.post('/user-safety/:id', authMiddleware, async (req, res) => {
    const targetUserId = req.params.id;
    const { category, note, evidenceUrl } = req.body || {};
    if (!/^\d{17,20}$/.test(targetUserId)) {
        return res.status(400).json({ error: 'Invalid User ID' });
    }
    if (!Object.hasOwn(CATEGORIES, category)) {
        return res.status(400).json({ error: 'Invalid category' });
    }
    if (!await isTeamMember(req.user.id)) {
        return res.status(403).json({ error: 'Only Disc-Tools team members can mark users' });
    }
    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 1000) : null;
    let cleanEvidenceUrl = null;
    if (typeof evidenceUrl === 'string') {
        try {
            const parsed = new URL(evidenceUrl.trim());
            if (['http:', 'https:'].includes(parsed.protocol)) cleanEvidenceUrl = parsed.href.slice(0, 1000);
        } catch {}
    }
    try {
        await db.query(`
            INSERT INTO user_safety_flags
                (target_user_id, category, note, evidence_url, created_by)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (target_user_id, category)
            WHERE resolved_at IS NULL
            DO UPDATE SET
                note = COALESCE(EXCLUDED.note, user_safety_flags.note),
                evidence_url = COALESCE(EXCLUDED.evidence_url, user_safety_flags.evidence_url),
                created_by = EXCLUDED.created_by,
                created_at = NOW()
        `, [targetUserId, category, cleanNote, cleanEvidenceUrl, req.user.id]);
        res.status(201).json({ success: true });
    } catch (error) {
        console.error('[USER-SAFETY] Mark failed:', error.message);
        res.status(500).json({ error: 'Failed to mark user' });
    }
});

router.delete('/user-safety/:id/:category', authMiddleware, async (req, res) => {
    const targetUserId = req.params.id;
    const category = req.params.category;
    if (!/^\d{17,20}$/.test(targetUserId) || !Object.hasOwn(CATEGORIES, category)) {
        return res.status(400).json({ error: 'Invalid input' });
    }
    if (!await isTeamMember(req.user.id)) {
        return res.status(403).json({ error: 'Only Disc-Tools team members can remove marks' });
    }
    try {
        const result = await db.query(`
            UPDATE user_safety_flags
            SET resolved_at = NOW(), resolved_by = $3
            WHERE target_user_id = $1 AND category = $2 AND resolved_at IS NULL
        `, [targetUserId, category, req.user.id]);
        res.json({ success: true, removed: result.rowCount });
    } catch (error) {
        console.error('[USER-SAFETY] Remove failed:', error.message);
        res.status(500).json({ error: 'Failed to remove mark' });
    }
});

module.exports = router;
