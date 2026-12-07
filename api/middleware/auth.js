const jwt = require('jsonwebtoken');
const db = require('../db');

const JWT_SECRET = process.env.JWT_SECRET;

async function authMiddleware(req, res, next) {
    const token = req.cookies?.token;
    const sessionId = req.cookies?.session_id;
    if (!token || !sessionId) {
        return res.status(401).json({ error: 'Not authenticated' });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
        const { rows } = await db.query(
            `SELECT 1
               FROM admin_sessions
              WHERE session_id = $1
                AND user_id = $2
                AND revoked IS NOT TRUE
                AND created_at > NOW() - INTERVAL '7 days'`,
            [sessionId, decoded.id]
        );
        if (rows.length === 0) {
            return res.status(401).json({ error: 'Session expired or revoked' });
        }
        req.user = decoded;
        req.sessionId = sessionId;
        next();
    } catch (err) {
        res.status(401).json({ error: 'Invalid token' });
    }
}

module.exports = authMiddleware;
