const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const db = require('../db');
const { discordFetch } = require('../utils/discord');

const GUILD_ID = process.env.GUILD_ID || '1502369884322136326';
const MEMBER_ROLE_ID = '1503082936990306455'; // verified Member role
const CACHE_MS = 12 * 60 * 60 * 1000; // member pool refreshes twice a day at most

let poolCache = { ids: null, timestamp: 0 };
let poolPromise = null;

async function fetchPool() {
    const token = process.env.DISCORD_BOT_TOKEN;
    if (!token) throw new Error('DISCORD_BOT_TOKEN not configured');

    // Guild has ~340 members; paginate anyway in case it grows past 1000.
    const members = [];
    let after = '0';
    for (let page = 0; page < 10; page++) {
        const batch = await discordFetch(
            `https://discord.com/api/v10/guilds/${GUILD_ID}/members?limit=1000&after=${after}`,
            token, 'Bot '
        );
        if (!Array.isArray(batch) || batch.length === 0) break;
        members.push(...batch);
        if (batch.length < 1000) break;
        after = batch[batch.length - 1].user.id;
    }

    const humans = members.filter(m => m.user && !m.user.bot && /^\d{17,20}$/.test(m.user.id));
    const verified = humans.filter(m => Array.isArray(m.roles) && m.roles.includes(MEMBER_ROLE_ID));
    let ids = (verified.length >= 5 ? verified : humans).map(m => m.user.id);

    // Never feature safety-marked or compromised accounts as the example.
    try {
        const [flags, compromised] = await Promise.all([
            db.query('SELECT DISTINCT target_user_id FROM user_safety_flags WHERE resolved_at IS NULL'),
            db.query('SELECT user_id FROM compromised_users')
        ]);
        const excluded = new Set([
            ...flags.rows.map(r => String(r.target_user_id)),
            ...compromised.rows.map(r => String(r.user_id))
        ]);
        const filtered = ids.filter(id => !excluded.has(id));
        if (filtered.length >= 5) ids = filtered;
    } catch (err) {
        console.error('[EXAMPLE-MEMBER] Safety exclusion failed:', err.message);
    }

    ids.sort();
    return ids;
}

async function getPool() {
    if (poolCache.ids && Date.now() - poolCache.timestamp < CACHE_MS) return poolCache.ids;
    if (!poolPromise) {
        poolPromise = fetchPool()
            .then(ids => {
                if (ids.length) poolCache = { ids, timestamp: Date.now() };
                return poolCache.ids || ids;
            })
            .catch(err => {
                console.error('[EXAMPLE-MEMBER] Pool fetch failed:', err.message);
                if (poolCache.ids) return poolCache.ids; // stale pool beats an error
                throw err;
            })
            .finally(() => { poolPromise = null; });
    }
    return poolPromise;
}

// Tools that show an example user ID. Order matters: it is the assignment
// order into the daily shuffle, so keep it stable (append new tools only).
const EXAMPLE_TOOLS = [
    'user-lookup',
    'account-checker',
    'alt-account-lookup',
    'avatar-cdn',
    'username-history',
    'snowflake-decoder',
    'collectibles-inspector' // shows two example IDs
];

// Deterministic Fisher-Yates shuffle of the pool, seeded by the Berlin date.
// Same order all day, new order at Berlin midnight. Assigning consecutive
// slots per tool guarantees every tool shows a different member that day
// (pool is far larger than the number of slots).
function dailyShuffle(ids, date) {
    const shuffled = ids.slice();
    let counter = 0;
    let block = null;
    let offset = 0;
    const nextInt = (max) => {
        if (!block || offset + 4 > block.length) {
            block = crypto.createHash('sha256')
                .update(`disc-tools-example:${date}:${counter++}`)
                .digest();
            offset = 0;
        }
        const value = block.readUInt32BE(offset);
        offset += 4;
        return value % max;
    };
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = nextInt(i + 1);
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
}

// Per-tool daily example members: real verified community members, a
// different person on every tool, stable within the day (Europe/Berlin),
// rotating at Berlin midnight. ?tool=<slug> returns that tool's pick;
// without it, returns the full per-tool map.
router.get('/example-member', async (req, res) => {
    try {
        const tool = req.query.tool ? String(req.query.tool) : null;
        if (tool && !EXAMPLE_TOOLS.includes(tool)) {
            return res.status(400).json({ error: 'Unknown tool' });
        }
        const ids = await getPool();
        if (!ids.length) return res.status(503).json({ error: 'No example member available' });
        const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
        const shuffled = dailyShuffle(ids, date);
        const picks = {};
        EXAMPLE_TOOLS.forEach((slug, i) => {
            picks[slug] = { userId: shuffled[i % shuffled.length] };
        });
        // Collectibles shows a second example: next unused slot after all tools.
        picks['collectibles-inspector'].userId2 =
            shuffled[EXAMPLE_TOOLS.length % shuffled.length];
        res.set('Cache-Control', 'public, max-age=3600');
        if (tool) {
            return res.json({ date, tool, ...picks[tool], poolSize: ids.length });
        }
        res.json({ date, poolSize: ids.length, tools: picks });
    } catch (err) {
        console.error('[EXAMPLE-MEMBER] Failed:', err.message);
        res.status(503).json({ error: 'Example member unavailable' });
    }
});

module.exports = router;
