const express = require('express');
const router = express.Router();
const db = require('../db');
const auth = require('../middleware/auth');
const { COOKIES, clearAuthCookies } = require('../utils/cookies');
const { rateLimit } = require('express-rate-limit');
const { getRateLimitKey } = require('../utils/clientIp');

const sessionLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: req => req.user?.id ? `user:${req.user.id}` : getRateLimitKey(req),
    validate: { keyGeneratorIpFallback: false }
});

// --- User session list (current user) ---
router.get('/sessions', auth, sessionLimiter, async (req, res) => {
    try {
        const result = await db.query(
            `SELECT id, session_id, user_agent, created_at, last_active AS last_used
             FROM admin_sessions
             WHERE user_id = $1 AND revoked = false
             ORDER BY last_active DESC`,
            [req.user.id]
        );
        res.json({ sessions: result.rows });
    } catch (e) {
        console.error('[SESSIONS] Fetch failed:', e.message);
        res.status(500).json({ error: 'Failed to fetch sessions' });
    }
});

// --- Revoke a session (current user) ---
router.delete('/sessions/:id', auth, sessionLimiter, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isInteger(id)) {
            return res.status(400).json({ error: 'Invalid session id' });
        }
        const result = await db.query(
            `UPDATE admin_sessions SET revoked = true
             WHERE id = $1 AND user_id = $2
             RETURNING session_id`,
            [id, req.user.id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Session not found' });
        }
        if (req.cookies[COOKIES.sessionId] === result.rows[0].session_id) {
            clearAuthCookies(res, req);
        }
        res.json({ success: true });
    } catch (e) {
        console.error('[SESSIONS] Revoke failed:', e.message);
        res.status(500).json({ error: 'Failed to revoke session' });
    }
});

module.exports = router;
