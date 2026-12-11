const { createHash, randomUUID } = require('node:crypto');

function describeClient(agent) {
    const ua = (typeof agent === 'string' ? agent : '').toLowerCase();
    const has = value => ua.includes(value);

    let device = 'Unknown device';
    if (has('ipad') || (has('macintosh') && has('mobile'))) device = 'iPad';
    else if (has('iphone') || has('ipod')) device = 'iPhone';
    else if (has('android')) device = has('mobile') ? 'Android phone' : 'Android tablet';
    else if (has('windows')) device = 'Windows device';
    else if (has('cros')) device = 'Chromebook';
    else if (has('macintosh')) device = 'Mac';
    else if (has('linux')) device = 'Linux device';

    let browser = 'Unknown browser';
    if (has('edg/') || has('edga/') || has('edgios/')) browser = 'Microsoft Edge';
    else if (has('opr/') || has('opera') || has('opt/')) browser = 'Opera';
    else if (has('samsungbrowser/')) browser = 'Samsung Internet';
    else if (has('firefox/') || has('fxios/')) browser = 'Firefox';
    else if (has('chrome/') || has('crios/')) browser = 'Chrome';
    else if (has('safari/')) browser = 'Safari';
    return { device, browser };
}

function createDeveloperSessions(db) {
    let schema;
    const ensureSchema = () => {
        schema ??= db.query(`
            CREATE TABLE IF NOT EXISTS developer_sessions (
                id UUID PRIMARY KEY,
                token_hash TEXT UNIQUE NOT NULL,
                user_id TEXT NOT NULL,
                device TEXT NOT NULL,
                browser TEXT NOT NULL,
                first_seen TIMESTAMPTZ NOT NULL,
                last_seen TIMESTAMPTZ NOT NULL,
                expires_at TIMESTAMPTZ NOT NULL,
                revoked_at TIMESTAMPTZ
            );
            CREATE INDEX IF NOT EXISTS developer_sessions_user_idx ON developer_sessions (user_id);
            CREATE INDEX IF NOT EXISTS developer_sessions_expiry_idx ON developer_sessions (expires_at);
            DELETE FROM developer_sessions WHERE expires_at <= NOW();
        `).catch(error => {
            schema = null;
            throw error;
        });
        return schema;
    };

    async function track(token, user, agent) {
        await ensureSchema();
        const hash = createHash('sha256').update(token).digest('hex');
        const { device, browser } = describeClient(agent || '');
        const { rows: [session] } = await db.query(`
            INSERT INTO developer_sessions (id, token_hash, user_id, device, browser, first_seen, last_seen, expires_at)
            SELECT $1, $2, $3, $4, $5, TO_TIMESTAMP($6), NOW(), TO_TIMESTAMP($7)
            WHERE TO_TIMESTAMP($7) > NOW()
            ON CONFLICT (token_hash) DO UPDATE SET last_seen = GREATEST(developer_sessions.last_seen, NOW())
            WHERE developer_sessions.user_id = EXCLUDED.user_id
                AND developer_sessions.revoked_at IS NULL AND developer_sessions.expires_at > NOW()
            RETURNING id
        `, [randomUUID(), hash, user.id, device, browser, user.iat, user.exp]);
        return session?.id;
    }

    async function list(userId, currentId) {
        const { rows } = await db.query(`
            SELECT id, device, browser, first_seen, last_seen, id = $2::uuid AS current
            FROM developer_sessions
            WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
            ORDER BY current DESC, last_seen DESC, id
        `, [userId, currentId]);
        return rows;
    }

    async function revoke(userId, sessionId) {
        const { rowCount } = await db.query(`
            UPDATE developer_sessions SET revoked_at = NOW()
            WHERE user_id = $1 AND id = $2 AND revoked_at IS NULL AND expires_at > NOW()
        `, [userId, sessionId]);
        return rowCount > 0;
    }

    async function pruneExpired() {
        await db.query('DELETE FROM developer_sessions WHERE expires_at <= NOW()');
    }

    return { track, list, revoke, pruneExpired };
}

module.exports = createDeveloperSessions;
