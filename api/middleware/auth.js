const jwt = require('jsonwebtoken');
const db = require('../db');
const { COOKIES } = require('../utils/cookies');

const JWT_SECRET = process.env.JWT_SECRET;

async function loadSession(req) {
    const token = req.cookies?.[COOKIES.token];
    const sessionId = req.cookies?.[COOKIES.sessionId];
    if (!token || !sessionId) {
        return { status: 401, error: 'Not authenticated' };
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
            return { status: 401, error: 'Session expired or revoked' };
        }
        return { user: decoded, sessionId };
    } catch (err) {
        return { status: 401, error: 'Invalid token' };
    }
}

async function resolveSession(req) {
    if (!req._authSession) {
        req._authSession = loadSession(req);
    }
    return req._authSession;
}

async function authMiddleware(req, res, next) {
    const session = await resolveSession(req);
    if (!session.user) {
        return res.status(session.status).json({ error: session.error });
    }
    req.user = session.user;
    req.sessionId = session.sessionId;
    next();
}

async function optionalAuth(req, res, next) {
    const session = await resolveSession(req);
    if (session.user) {
        req.user = session.user;
        req.sessionId = session.sessionId;
    }
    next();
}

module.exports = authMiddleware;
module.exports.resolveSession = resolveSession;
module.exports.optionalAuth = optionalAuth;
