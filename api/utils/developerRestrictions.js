function createDeveloperRestrictions(db) {
    let schema;
    const ensureSchema = () => {
        schema ??= db.query(`
            CREATE TABLE IF NOT EXISTS developer_rate_limit_violations (
                id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                user_id TEXT NOT NULL,
                token_id TEXT NOT NULL,
                occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                blocked_until TIMESTAMPTZ NOT NULL,
                account_wide BOOLEAN NOT NULL
            );
            CREATE INDEX IF NOT EXISTS developer_rate_limit_violations_user_idx
                ON developer_rate_limit_violations (user_id, occurred_at DESC);
        `).catch(error => {
            schema = null;
            throw error;
        });
        return schema;
    };

    const activeBlockQuery = `
        SELECT CEIL(EXTRACT(EPOCH FROM (MAX(blocked_until) - NOW())))::int AS retry_after
        FROM developer_rate_limit_violations
        WHERE user_id = $1 AND (account_wide OR token_id = $2) AND blocked_until > NOW()
    `;

    async function activeBlock(userId, tokenId) {
        await ensureSchema();
        const { rows: [row] } = await db.query(activeBlockQuery, [userId, tokenId]);
        return row.retry_after;
    }

    async function recordViolation(userId, tokenId) {
        await ensureSchema();
        const client = await db.getClient();
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [userId]);
            const { rows: [active] } = await client.query(activeBlockQuery, [userId, tokenId]);
            let seconds = active.retry_after;
            if (!seconds) {
                const { rows: [recent] } = await client.query(`
                    SELECT COUNT(*)::int AS violations
                    FROM developer_rate_limit_violations
                    WHERE user_id = $1 AND occurred_at > NOW() - INTERVAL '24 hours'
                `, [userId]);
                const durations = [60, 300, 1800, 3600];
                seconds = durations[Math.min(recent.violations, durations.length - 1)];
                await client.query(`
                    INSERT INTO developer_rate_limit_violations
                        (user_id, token_id, blocked_until, account_wide)
                    VALUES ($1, $2, NOW() + ($3::int * INTERVAL '1 second'), $4)
                `, [userId, tokenId, seconds, recent.violations >= 2]);
            }
            await client.query('COMMIT');
            return seconds;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    async function getProfile(userId) {
        await ensureSchema();
        const { rows: [summary] } = await db.query(`
            SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE occurred_at > NOW() - INTERVAL '24 hours')::int AS recent,
                MAX(blocked_until) FILTER (WHERE account_wide AND blocked_until > NOW()) AS account_block_until
            FROM developer_rate_limit_violations
            WHERE user_id = $1
        `, [userId]);
        const { rows: restrictedKeys } = await db.query(`
            SELECT token.id::text AS id, token.name, MAX(violation.blocked_until) AS blocked_until
            FROM developer_rate_limit_violations AS violation
            JOIN developer_api_tokens AS token ON token.id::text = violation.token_id
                AND token.user_id = violation.user_id
            WHERE violation.user_id = $1 AND NOT violation.account_wide
                AND violation.blocked_until > NOW()
                AND (token.expires_at IS NULL OR token.expires_at > NOW())
            GROUP BY token.id, token.name
            ORDER BY blocked_until DESC
        `, [userId]);
        return { ...summary, restricted_keys: restrictedKeys };
    }

    return { activeBlock, recordViolation, getProfile };
}

module.exports = createDeveloperRestrictions;
