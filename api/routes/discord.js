const express = require('express');
const axios = require('axios');
const router = express.Router();
const authMiddleware = require('../middleware/auth');

const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN || null;
const GUILD_ID = process.env.GUILD_ID || '1502369884322136326';

const { discordFetch, apiCache } = require('../utils/discord');
const { hashIP, hashIPLegacy } = require('../utils/ip');
const db = require('../db');
const { getClientIp, getIpPrefix } = require('../utils/clientIp');
const { HOST_COOKIE, COOKIES } = require('../utils/cookies');

async function refreshDiscordToken(refreshToken) {
    const r = await axios.post('https://discord.com/api/oauth2/token', new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        grant_type: 'refresh_token',
        refresh_token: refreshToken
    }), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    return r.data;
}

// --- User Guilds ---
router.get('/user/guilds', authMiddleware, async (req, res) => {
    try {
        let accessToken = req.cookies[COOKIES.discordAt];
        if (!accessToken) {
            return res.status(401).json({ error: 'Session expired, please log in again' });
        }

        try {
            const guilds = await discordFetch('https://discord.com/api/v10/users/@me/guilds', accessToken, 'Bearer ');
            return res.json(guilds);
        } catch (fetchErr) {
            if (fetchErr.response?.status !== 401) throw fetchErr;

            const refreshToken = req.cookies[COOKIES.discordRefresh];
            if (!refreshToken) throw fetchErr;

            const fresh = await refreshDiscordToken(refreshToken);
            const cookieOptions = { ...HOST_COOKIE, maxAge: 7 * 24 * 60 * 60 * 1000 };
            res.cookie(COOKIES.discordAt, fresh.access_token, cookieOptions);
            if (fresh.refresh_token) {
                res.cookie(COOKIES.discordRefresh, fresh.refresh_token, cookieOptions);
            }
            const guilds = await discordFetch('https://discord.com/api/v10/users/@me/guilds', fresh.access_token, 'Bearer ');
            res.json(guilds);
        }
    } catch (err) {
        res.status(err.response ? err.response.status : 500).json({ error: 'Internal Error' });
    }
});

// --- Guild Lookup ---
router.get('/guilds/:id', async (req, res) => {
    let guildId = req.params.id;

    // Input Validation
    if (!guildId || !/^\d{17,20}$/.test(guildId)) {
        return res.status(400).json({ error: 'Invalid Guild ID' });
    }

    if (!BOT_TOKEN) {
        return res.status(503).json({ error: 'Guild lookup requires a bot token (not configured).' });
    }

    try {
        const guild = await discordFetch(`https://discord.com/api/v10/guilds/${guildId}?with_counts=true`, BOT_TOKEN, 'Bot ');
        res.json(guild);
    } catch (err) {
        const status = err.response ? err.response.status : 500;
        res.status(status).json({ error: 'Failed to fetch guild details.' });
    }
});

// --- User Lookup ---
router.get('/users/:id', async (req, res) => {
    const userId = req.params.id;

    if (!/^\d{17,20}$/.test(userId)) {
        return res.status(400).json({ error: 'Invalid User ID' });
    }

    if (!BOT_TOKEN) {
        return res.status(503).json({ error: 'Bot token not configured' });
    }

    try {
        // NOTE: users/{id}/profile (full badge list incl. Nitro tenure, boost, quests,
        // gifting, etc.) is rejected for bot tokens ("Bots cannot use this endpoint")
        // and for OAuth2 user tokens (401 Unauthorized, tested for self and other users
        // on API v6-v10 with a freshly refreshed token). It only accepts user account
        // tokens, which this app does not use. public_flags from the base endpoint is
        // therefore all that's available here.
        const user = await discordFetch(`https://discord.com/api/v10/users/${userId}`, BOT_TOKEN, 'Bot ');
        const data = Object.assign({}, user);

        // Server Booster badge: premium_since from guild member data (bot can see this
        // for members of its own guild). This is the only non-flag badge reachable
        // with a bot token.
        try {
            const member = await discordFetch(
                `https://discord.com/api/v10/guilds/${GUILD_ID}/members/${userId}`, BOT_TOKEN, 'Bot '
            );
            if (member && member.premium_since) {
                data.premium_since = member.premium_since;
            }
        } catch (_) {
            // user is not in the bot's guild — no booster data
        }

        res.json(data);
    } catch (err) {
        console.error(`[USER LOOKUP] Failed for ${userId}:`, err.message);
        res.status(err.response ? err.response.status : 500).json({ error: 'Failed to fetch user' });
    }
});

// --- VPN Check ---
router.get('/security/vpn-check', async (req, res) => {
    let ip = getClientIp(req);

    // Sanitize IPv4 mapped IPv6
    if (ip.startsWith('::ffff:')) ip = ip.split(':').pop();

    if (ip === '::1' || ip === '127.0.0.1' || ip.startsWith('192.168.') || ip.startsWith('10.')) {
        return res.json({ isVpn: false, ip, type: 'Local' });
    }

    // Strict IP chars only (blocks query/path injection into the proxycheck URL).
    if (typeof ip !== 'string' || ip.length === 0 || ip.length > 45 || !/^[0-9a-fA-F.:]+$/.test(ip)) {
        return res.json({ isVpn: false, ip: 'invalid', error: 'Invalid IP' });
    }

    try {
        const response = await axios.get(`https://proxycheck.io/v2/${ip}?vpn=1&asn=1`, { timeout: 3000 });
        const data = response.data;

        if (data.status !== 'ok') {
            console.error(`[VPN CHECK] API Error for ${ip}:`, data.message || 'Unknown error');
            return res.json({ isVpn: false, ip, error: 'API Status Error' });
        }

        const ipData = data[ip];
        if (!ipData) {
            return res.json({ isVpn: false, ip, error: 'IP not found in response' });
        }

        const isVpn = ipData.proxy === 'yes' || ipData.type === 'VPN' || ipData.type === 'Proxy' || ipData.type === 'Hosting';

        res.json({
            isVpn,
            ip,
            type: ipData.type || 'Unknown',
            asn: ipData.asn || 'Unknown',
            provider: ipData.provider || 'Unknown'
        });
    } catch (err) {
        console.error(`[VPN CHECK] Failed for ${ip}:`, err.message);
        res.json({ isVpn: false, ip, error: 'Fetch failed' });
    }
});

// --- Ban Check ---
router.get('/security/ban-check', async (req, res) => {
    let ip = getClientIp(req);
    if (typeof ip === 'string' && ip.includes(',')) ip = ip.split(',')[0].trim();
    if (ip.startsWith('::ffff:')) ip = ip.split(':').pop();

    if (ip === '::1' || ip === '127.0.0.1') {
        return res.json({ isBanned: false });
    }

    try {
        const prefix = getIpPrefix(ip);
        const hashes = [...new Set([hashIP(prefix), hashIPLegacy(prefix), hashIP(ip), hashIPLegacy(ip)])];
        const params = hashes.map((_, index) => `$${index + 1}`).join(', ');
        const result = await db.query(
            `SELECT user_id FROM blocked_ips WHERE ip_hash IN (${params}) LIMIT 1`,
            hashes
        );
        res.json({ isBanned: result.rows.length > 0 });
    } catch (err) {
        console.error('[BAN CHECK] Failed:', err.message);
        res.json({ isBanned: false, error: 'Check failed' });
    }
});

// --- Config ---
router.get('/config', (req, res) => {
    const DISCORD_INVITE = process.env.DISCORD_INVITE || null;
    res.json({ discordInvite: DISCORD_INVITE });
});

// --- Invite Bot Callback Proxy ---
router.post('/invite/bot/callback', async (req, res) => {
    try {
        const response = await axios.post('http://127.0.0.1:3005/api/invite/bot/callback', req.body, {
            headers: {
                'Content-Type': 'application/json',
                ...(req.headers.cookie ? { Cookie: req.headers.cookie } : {})
            },
            timeout: 10000
        });
        if (response.headers['set-cookie']) {
            res.setHeader('Set-Cookie', response.headers['set-cookie']);
        }
        res.status(response.status).json(response.data);
    } catch (error) {
        if (error.response?.headers['set-cookie']) {
            res.setHeader('Set-Cookie', error.response.headers['set-cookie']);
        }
        console.error('[API PROXY] Error forwarding callback to Disc-Tools bot:', error.message);
        if (error.code === 'ECONNREFUSED') {
            return res.status(502).json({
                success: false,
                error: 'The Disc-Tools bot service is currently offline or starting up.'
            });
        }
        res.status(error.response?.status || 500).json(error.response?.data || {
            success: false,
            error: 'Failed to process bot authorization'
        });
    }
});

module.exports = router;

