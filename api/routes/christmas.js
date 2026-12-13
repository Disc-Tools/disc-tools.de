const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const db = require('../db');
const auth = require('../middleware/auth');
const { optionalAuth } = require('../middleware/auth');
const { getClientIp } = require('../utils/clientIp');

// Contest ends 2026-12-26 23:59:59 Europe/Berlin (CET, UTC+1).
const CONTEST_END_MS = Date.UTC(2026, 11, 26, 22, 59, 59);
const TOKEN_TTL_MS = 30 * 60 * 1000; // endless runs + pause-on-blur headroom
const MAX_DURATION_MS = 30 * 60 * 1000;

let tablesReady = null;
function ensureTables() {
    if (!tablesReady) {
        tablesReady = (async () => {
            await db.query(`
                CREATE TABLE IF NOT EXISTS christmas_scores (
                    user_id TEXT PRIMARY KEY,
                    username TEXT NOT NULL,
                    avatar TEXT,
                    discriminator TEXT,
                    best_score INTEGER NOT NULL DEFAULT 0,
                    runs INTEGER NOT NULL DEFAULT 0,
                    best_at TIMESTAMPTZ,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )`);
            await db.query(`
                CREATE TABLE IF NOT EXISTS christmas_runs (
                    token_hash TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    ip_hash TEXT,
                    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    expires_at TIMESTAMPTZ NOT NULL,
                    used_at TIMESTAMPTZ,
                    score INTEGER,
                    accepted BOOLEAN
                )`);
            await db.query(`CREATE INDEX IF NOT EXISTS christmas_runs_user_started_idx
                            ON christmas_runs (user_id, started_at DESC)`);
            await db.query(`CREATE INDEX IF NOT EXISTS christmas_scores_best_idx
                            ON christmas_scores (best_score DESC, best_at ASC)`);
        })().catch(err => { tablesReady = null; throw err; });
    }
    return tablesReady;
}

function hash(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function avatarUrl(userId, avatar, discriminator) {
    if (/^\d{17,20}$/.test(userId) && /^(?:a_)?[a-f0-9]{32}$/.test(avatar || '')) {
        const format = avatar.startsWith('a_') ? 'gif' : 'webp';
        return `https://cdn.discordapp.com/avatars/${userId}/${avatar}.${format}?size=64`;
    }
    let index = 0;
    if (/^\d{17,20}$/.test(userId)) {
        index = discriminator && discriminator !== '0'
            ? Number(discriminator) % 5
            : Number((BigInt(userId) >> 22n) % 6n);
    }
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

function contestState() {
    const now = Date.now();
    return { endsAt: new Date(CONTEST_END_MS).toISOString(), ended: now > CONTEST_END_MS, serverNow: new Date(now).toISOString() };
}

// Start a ranked run. Logged-out users play the demo client-side and never
// reach this endpoint.
router.post('/christmas/start', auth, async (req, res) => {
    try {
        await ensureTables();
        const state = contestState();
        if (state.ended) return res.json({ ...state, token: null });

        const userId = String(req.user.id);
        const ipHash = hash(getClientIp(req));
        const { rows } = await db.query(
            `SELECT
               COUNT(*) FILTER (WHERE user_id = $1) AS user_runs,
               COUNT(*) FILTER (WHERE ip_hash = $2) AS ip_runs
             FROM christmas_runs
             WHERE started_at > NOW() - INTERVAL '1 hour' AND (user_id = $1 OR ip_hash = $2)`,
            [userId, ipHash]
        );
        if (Number(rows[0].user_runs) >= 40 || Number(rows[0].ip_runs) >= 80) {
            return res.status(429).json({ error: 'Too many runs, take a short break.', code: 'rate_limited' });
        }

        const token = crypto.randomBytes(32).toString('hex');
        await db.query(
            `INSERT INTO christmas_runs (token_hash, user_id, ip_hash, expires_at)
             VALUES ($1, $2, $3, NOW() + ($4 || ' milliseconds')::interval)`,
            [hash(token), userId, ipHash, String(TOKEN_TTL_MS)]
        );
        // Opportunistic cleanup of stale unused tokens.
        db.query(`DELETE FROM christmas_runs WHERE expires_at < NOW() - INTERVAL '1 day' AND used_at IS NULL`).catch(() => {});
        res.set('Cache-Control', 'no-store');
        return res.json({ ...state, token, endless: true });
    } catch (err) {
        console.error('[CHRISTMAS] start failed:', err.message);
        return res.status(500).json({ error: 'Could not start a ranked run.' });
    }
});

function validateRun(body, elapsedMs) {
    const score = body.score, catches = body.catches, golden = body.golden;
    const livesLost = body.livesLost, durationMs = body.durationMs;
    for (const v of [score, catches, golden, livesLost, durationMs]) {
        if (!Number.isInteger(v) || v < 0) return 'invalid_payload';
    }
    if (durationMs > MAX_DURATION_MS) return 'duration_too_long';
    if (durationMs < 3000) return 'duration_too_short';
    // Server clock must cover the claimed play time (pause-on-blur can only
    // make server elapsed longer, never shorter).
    if (elapsedMs < durationMs - 2500) return 'elapsed_too_short';
    if (livesLost > 3) return 'invalid_lives';
    // Endless mode: a ranked run only ends when all 3 lives are gone.
    if (livesLost !== 3) return 'incomplete_run';
    if (golden > catches) return 'invalid_golden';
    // Score is fully determined by the catch breakdown.
    if (score !== (catches - golden) * 10 + golden * 50) return 'score_mismatch';
    const seconds = durationMs / 1000;
    // Spawn interval ramps 900ms -> 220ms (floor at ~73s). Integral of the
    // spawn rate over the run + generous headroom bounds total catches
    // (catches can never exceed spawns; gifts are only ~52-62% of spawns).
    const rampEnd = (900 - 220) / 9.33; // seconds until interval floor
    const rampSeconds = Math.min(seconds, rampEnd);
    let spawns = -(1000 / 9.33) * Math.log((900 - 9.33 * rampSeconds) / 900);
    if (seconds > rampEnd) spawns += (seconds - rampEnd) * (1000 / 220);
    const maxCatches = Math.floor(spawns * 1.25) + 6;
    if (catches > maxCatches) return 'too_many_catches';
    // Golden gifts are ~9-12% of gifts; allow a very lucky run.
    if (golden > Math.ceil(catches * 0.25) + 2) return 'too_many_golden';
    if (score > seconds * 48 + 120) return 'score_too_high';
    return null;
}

router.post('/christmas/submit', auth, async (req, res) => {
    try {
        await ensureTables();
        const state = contestState();
        if (state.ended) return res.status(403).json({ error: 'The contest has ended.', code: 'contest_ended', ...state });
        const token = typeof req.body?.token === 'string' ? req.body.token : '';
        if (!/^[a-f0-9]{64}$/.test(token)) return res.status(400).json({ error: 'Invalid run token.', code: 'invalid_token' });
        const userId = String(req.user.id);

        // Claim the token atomically: one-time use, owner-bound, unexpired.
        const { rows } = await db.query(
            `UPDATE christmas_runs SET used_at = NOW()
              WHERE token_hash = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > NOW()
              RETURNING started_at`,
            [hash(token), userId]
        );
        if (!rows.length) return res.status(400).json({ error: 'Run token invalid, expired or already used.', code: 'invalid_token' });

        const elapsedMs = Date.now() - new Date(rows[0].started_at).getTime();
        const problem = validateRun(req.body || {}, elapsedMs);
        if (problem) {
            console.warn(`[CHRISTMAS] Rejected score user=${userId} reason=${problem} score=${req.body?.score}`);
            await db.query(`UPDATE christmas_runs SET accepted = FALSE, score = $2 WHERE token_hash = $1`,
                [hash(token), Number.isInteger(req.body?.score) ? req.body.score : null]).catch(() => {});
            return res.status(422).json({ error: 'That score could not be verified.', code: 'unverified_score' });
        }

        const score = req.body.score;
        const username = String(req.user.global_name || req.user.username || 'Unknown').slice(0, 64);
        const { rows: saved } = await db.query(
            `INSERT INTO christmas_scores (user_id, username, avatar, discriminator, best_score, runs, best_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, 1, NOW(), NOW())
             ON CONFLICT (user_id) DO UPDATE SET
                username = EXCLUDED.username,
                avatar = EXCLUDED.avatar,
                discriminator = EXCLUDED.discriminator,
                runs = christmas_scores.runs + 1,
                best_score = GREATEST(christmas_scores.best_score, EXCLUDED.best_score),
                best_at = CASE WHEN EXCLUDED.best_score > christmas_scores.best_score THEN NOW() ELSE christmas_scores.best_at END,
                updated_at = NOW()
             RETURNING best_score, runs`,
            [userId, username, req.user.avatar || null, req.user.discriminator || null, score]
        );
        await db.query(`UPDATE christmas_runs SET accepted = TRUE, score = $2 WHERE token_hash = $1`, [hash(token), score]).catch(() => {});

        const { rows: rankRows } = await db.query(
            `SELECT COUNT(*) + 1 AS rank FROM christmas_scores WHERE best_score > $1`, [saved[0].best_score]);
        res.set('Cache-Control', 'no-store');
        return res.json({
            accepted: true, score, bestScore: saved[0].best_score,
            isBest: score >= saved[0].best_score, runs: saved[0].runs,
            rank: Number(rankRows[0].rank), ...state
        });
    } catch (err) {
        console.error('[CHRISTMAS] submit failed:', err.message);
        return res.status(500).json({ error: 'Could not save your score.' });
    }
});

router.get('/christmas/leaderboard', optionalAuth, async (req, res) => {
    try {
        await ensureTables();
        const state = contestState();
        const { rows } = await db.query(
            `SELECT user_id, username, avatar, discriminator, best_score
               FROM christmas_scores WHERE best_score > 0
              ORDER BY best_score DESC, best_at ASC LIMIT 25`);
        const leaderboard = rows.map((row, i) => ({
            rank: i + 1,
            username: row.username,
            avatarUrl: avatarUrl(String(row.user_id), row.avatar, row.discriminator),
            bestScore: row.best_score,
            winner: state.ended && i < 3
        }));
        let me = null;
        if (req.user) {
            const userId = String(req.user.id);
            const { rows: mine } = await db.query(
                `SELECT best_score, runs,
                        (SELECT COUNT(*) + 1 FROM christmas_scores s2 WHERE s2.best_score > s.best_score) AS rank
                   FROM christmas_scores s WHERE s.user_id = $1`, [userId]);
            me = {
                userId,
                username: String(req.user.global_name || req.user.username || 'Unknown'),
                avatarUrl: avatarUrl(userId, req.user.avatar, req.user.discriminator),
                bestScore: mine[0]?.best_score ?? null,
                runs: mine[0]?.runs ?? 0,
                rank: mine[0] ? Number(mine[0].rank) : null
            };
        }
        res.set('Cache-Control', 'no-store');
        return res.json({ ...state, leaderboard, me });
    } catch (err) {
        console.error('[CHRISTMAS] leaderboard failed:', err.message);
        return res.status(500).json({ error: 'Could not load the leaderboard.' });
    }
});

module.exports = router;
