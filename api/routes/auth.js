const crypto = require('crypto');
const { isIP } = require('node:net');

function normalizeTokenIP(value) {
    if (typeof value !== 'string' || value.includes('%') || !isIP(value)) return null;
    if (isIP(value) === 4) return value;
    const address = new URL('http://[' + value + ']').hostname.slice(1, -1);
    const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(address);
    if (!mapped) return address;
    return mapped.slice(1).flatMap(part => {
        const word = parseInt(part, 16);
        return [word >> 8, word & 255];
    }).join('.');
}
function tokenIPList(body) {
    const values = body?.allowedIPs ?? (body?.allowedIP == null || body.allowedIP === '' ? [] : [body.allowedIP]);
    if (!Array.isArray(values) || values.length > 32) return null;
    const addresses = values.map(value => typeof value === 'string' ? normalizeTokenIP(value.trim()) : null);
    return addresses.includes(null) ? null : [...new Set(addresses)];
}

const express = require('express');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const router = express.Router();
const { resolveSession } = require('../middleware/auth');

const JWT_SECRET = process.env.JWT_SECRET;
const DEVELOPER_JWT_SECRET = JWT_SECRET &&
    crypto.createHmac('sha256', JWT_SECRET).update('disc-tools-developer-session-v1').digest();
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const REDIRECT_URI = process.env.DISCORD_REDIRECT_URI;
const DEVELOPER_ORIGIN = 'https://developers.disc-tools.de';
const DEVELOPER_HOST = 'developers.disc-tools.de';
const DEVELOPER_STATE = '__Host-developer-oauth-state';
const DEVELOPER_SESSION = '__Host-developer-session';
const DEVELOPER_AUDIENCE = 'disc-tools-developer-portal';
const DEVELOPER_COOKIE = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
const DEVELOPER_REDIRECT_URI = DEVELOPER_ORIGIN + '/auth/callback';
const DEVELOPER_BANNED_PATH = '/blocked/banned/';
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN || null;
const GUILD_ID = process.env.GUILD_ID || '1502369884322136326';

const db = require('../db');
const developerSessions = require('../utils/developerSessions')(db);
const { discordFetch } = require('../utils/discord');
const { hashIP } = require('../utils/ip');
const { getClientIp, getRateLimitKey } = require('../utils/clientIp');
const { HOST_COOKIE, COOKIES, clearLegacyCookies, clearAuthCookies } = require('../utils/cookies');
const { encryptToken } = require('../utils/tokenCrypto');

const authRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: req => getRateLimitKey(req),
    validate: { keyGeneratorIpFallback: false }
});
router.use(authRateLimiter);

async function isDeveloperBanned(userId) {
    const result = await db.query('SELECT 1 FROM blocked_users WHERE user_id = $1', [userId]);
    return result.rowCount > 0;
}

function sendDeveloperBan(res) {
    res.set('X-Developer-Access-Block', 'banned');
    return res.status(403).json({ error: 'Developer access has been banned.', code: 'DEVELOPER_BANNED' });
}

// --- OAuth2 Login Flow ---
// Return-to-origin after login: only same-site relative paths (or the
// allowlisted Disc-Tools subdomains used by partner/admin/dash flows).
// Anything else falls back, so this can never become an open redirect.
const RETURN_HOSTS = new Set([
    'disc-tools.de', 'www.disc-tools.de', 'partner.disc-tools.de',
    'admin.disc-tools.de', 'dash.disc-tools.de', 'advertising.disc-tools.de', 'ads.disc-tools.de', 'jobs.disc-tools.de'
]);

function isAuthLoopPath(pathname) {
    return pathname === '/login'
        || pathname.startsWith('/api/auth/')
        || pathname.startsWith('/auth/')
        || pathname.startsWith('/success/login');
}

function validateReturnTo(value, fallback = '/u/') {
    if (typeof value !== 'string' || !value || value.length > 800) return fallback;
    // No control chars, no backslashes (browsers treat /\host as //host).
    if (/[\u0000-\u001f\u007f\\]/.test(value)) return fallback;
    if (value.startsWith('/')) {
        if (value.startsWith('//')) return fallback;
        let decodedPath;
        try {
            decodedPath = decodeURIComponent(value.split(/[?#]/)[0]);
        } catch {
            return fallback;
        }
        if (decodedPath.startsWith('//') || decodedPath.includes('\\') || isAuthLoopPath(decodedPath)) {
            return fallback;
        }
        return value;
    }
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password
            || !RETURN_HOSTS.has(url.hostname) || isAuthLoopPath(url.pathname)) {
            return fallback;
        }
        return url.toString();
    } catch {
        return fallback;
    }
}

function startLogin(req, res, developer = false) {
    const redirect = validateReturnTo(req.query.redirect, '/u/');
    if (developer && req.hostname !== DEVELOPER_HOST) return res.sendStatus(404);
    const redirectUri = developer ? DEVELOPER_REDIRECT_URI : REDIRECT_URI;
    if (!developer) res.cookie(COOKIES.redirectTo, redirect, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 10 * 60 * 1000
    });
    const state = crypto.randomBytes(16).toString('hex');
    res.cookie(developer ? DEVELOPER_STATE : COOKIES.oauthState, state, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 10 * 60 * 1000
    });
    const scope = developer ? 'identify%20email%20guilds.join' : 'identify%20email%20guilds%20guilds.join%20connections';
    const url = `https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scope}&prompt=consent&state=${state}`;
    res.set('Cache-Control', 'no-store');
    res.redirect(url);
}
router.get('/login', (req, res) => startLogin(req, res));
router.get('/developer-login', (req, res) => startLogin(req, res, true));

async function joinDiscToolsGuild(userId, accessToken) {
    if (BOT_TOKEN) {
        try {
            await axios.get(`https://discord.com/api/v10/guilds/${GUILD_ID}/members/${userId}`, {
                headers: { Authorization: `Bot ${BOT_TOKEN}` }
            });
        } catch (joinCheckError) {
            if (joinCheckError.response && joinCheckError.response.status === 404) {
                try {
                    await axios.put(`https://discord.com/api/v10/guilds/${GUILD_ID}/members/${userId}`, {
                        access_token: accessToken
                    }, {
                        headers: {
                            Authorization: `Bot ${BOT_TOKEN}`,
                            'Content-Type': 'application/json'
                        }
                    });
                } catch (joinError) {
                    console.error('[AUTH] Failed to auto-join user:', joinError.message);
                }
            }
        }
    }
}

// --- OAuth2 Callback ---
async function handleAuthCallback(req, res, developer = false) {
    res.set('Cache-Control', 'no-store');
    if (developer && req.hostname !== DEVELOPER_HOST) return res.sendStatus(404);
    const stateCookie = developer ? DEVELOPER_STATE : COOKIES.oauthState;
    const redirectUri = developer ? DEVELOPER_REDIRECT_URI : REDIRECT_URI;
    const code = req.query.code;

    const expectedState = req.cookies[stateCookie];
    const receivedState = req.query.state;
    if (!expectedState || !receivedState || expectedState !== receivedState) {
        return res.status(403).send('Invalid state parameter – possible CSRF attack.');
    }
    res.clearCookie(stateCookie, HOST_COOKIE);

    // User cancelled/denied on Discord: send them back where they started.
    if (!code) {
        if (req.query.error && !developer) {
            const backTo = validateReturnTo(req.cookies[COOKIES.redirectTo], '/');
            res.clearCookie(COOKIES.redirectTo, HOST_COOKIE);
            return res.redirect(backTo);
        }
        return res.status(400).send('No code provided');
    }

    try {
        const tokenResponse = await axios.post('https://discord.com/api/oauth2/token', new URLSearchParams({
            client_id: CLIENT_ID,
            client_secret: CLIENT_SECRET,
            grant_type: 'authorization_code',
            code: code,
            redirect_uri: redirectUri
        }), {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        });

        const accessToken = tokenResponse.data.access_token;
        const refreshToken = tokenResponse.data.refresh_token;

        const userResponse = await axios.get('https://discord.com/api/v10/users/@me', {
            headers: { Authorization: `Bearer ${accessToken}` }
        });

        const u = userResponse.data;
        if (developer && await isDeveloperBanned(u.id)) {
            res.clearCookie(DEVELOPER_SESSION, DEVELOPER_COOKIE);
            return res.redirect(DEVELOPER_ORIGIN + DEVELOPER_BANNED_PATH);
        }
        await joinDiscToolsGuild(u.id, accessToken);

        if (developer) {
            const developerToken = jwt.sign({
                id: u.id,
                username: u.username,
                global_name: u.global_name,
                avatar: u.avatar,
                discriminator: u.discriminator,
                email: u.email || null,
                verified: u.verified === true
            }, DEVELOPER_JWT_SECRET, {
                expiresIn: '8h', algorithm: 'HS256', audience: DEVELOPER_AUDIENCE, jwtid: crypto.randomUUID()
            });
            const session = await developerSessions.track(developerToken, jwt.decode(developerToken), req.get('User-Agent'));
            if (!session) return res.sendStatus(503);
            await developerSessions.pruneExpired().catch(error => {
                console.warn('[AUTH] Failed to clean up expired developer sessions:', error.message);
            });
            res.cookie(DEVELOPER_SESSION, developerToken, {
                ...DEVELOPER_COOKIE,
                maxAge: 8 * 60 * 60 * 1000
            });
            return res.redirect(DEVELOPER_ORIGIN + '/');
        }

        const authTime = Math.floor(Date.now() / 1000);
        const token = jwt.sign({
            id: u.id,
            username: u.username,
            global_name: u.global_name,
            avatar: u.avatar,
            discriminator: u.discriminator,
            public_flags: u.public_flags,
            email: u.email || null,
            verified: u.verified || false,
            banner: u.banner || null,
            accent_color: u.accent_color || null,
            avatar_decoration_data: u.avatar_decoration_data || null,
            premium_type: u.premium_type ?? 0,
            mfa_enabled: u.mfa_enabled ?? false,
            auth_time: authTime
        }, JWT_SECRET, { expiresIn: '7d', algorithm: 'HS256' });

        const cookieOptions = {
            httpOnly: true,
            secure: true,
            sameSite: 'lax',
            path: '/',
            maxAge: 7 * 24 * 60 * 60 * 1000
        };
        const strictCookieOptions = {
            httpOnly: true,
            secure: true,
            sameSite: 'lax',
            path: '/',
            maxAge: 7 * 24 * 60 * 60 * 1000
        };

        if (!developer) clearLegacyCookies(res, undefined, req);
        res.cookie(COOKIES.token, token, strictCookieOptions);
        res.cookie(COOKIES.discordAt, accessToken, cookieOptions);
        res.cookie(COOKIES.discordRefresh, refreshToken, cookieOptions);

        // Track session
        const sessionId = crypto.randomUUID();
        const ip = getClientIp(req);
        const ipHash = hashIP(ip);
        try {
            await db.query(
                `INSERT INTO admin_sessions (user_id, username, global_name, avatar, session_id, user_agent, refresh_token, ip_hash)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [u.id, u.username, u.global_name, u.avatar, sessionId, req.headers['user-agent'] || null, encryptToken(refreshToken), ipHash]
            );
            res.cookie(COOKIES.sessionId, sessionId, strictCookieOptions);
        } catch (e) {
            console.error('[AUTH] Session tracking failed:', e.message);
        }
        // Back to the page the user clicked Login on (validated, same-site only).
        const redirectTo = validateReturnTo(req.cookies[COOKIES.redirectTo], '/');
        res.clearCookie(COOKIES.redirectTo, HOST_COOKIE);
        res.redirect(redirectTo);
    } catch (error) {
        console.error('[AUTH] Callback failed:', error.message);
        res.status(500).send('Authentication failed.');
    }
}

router.get('/callback', (req, res) => handleAuthCallback(req, res));
router.get('/developer-callback', (req, res) => handleAuthCallback(req, res, true));

const DEVELOPER_GUILD_ID = '1502369884322136326';
const DEVELOPER_NO_PREMIUM_ROLE = '1513630971679736078';
async function getDeveloperMember(userId) {
    if (!BOT_TOKEN) throw new Error('Discord role verification is unavailable.');
    const response = await axios.get(
        `https://discord.com/api/v10/guilds/${DEVELOPER_GUILD_ID}/members/${userId}`,
        { headers: { Authorization: `Bot ${BOT_TOKEN}` }, timeout: 5000 }
    );
    return response.data;
}

function verifyDeveloperSession(token) {
    try {
        const user = jwt.verify(token, DEVELOPER_JWT_SECRET, {
            algorithms: ['HS256'], audience: DEVELOPER_AUDIENCE
        });
        if (typeof user.id === 'string' && /^\d{17,20}$/.test(user.id) &&
            Number.isInteger(user.iat) && Number.isInteger(user.exp)) return user;
    } catch {
        return null;
    }
    return null;
}

async function requireDeveloperSession(req, res, next) {
    res.set('Cache-Control', 'private, no-store');
    if (req.hostname !== DEVELOPER_HOST) return res.sendStatus(404);
    const token = req.cookies[DEVELOPER_SESSION];
    const user = verifyDeveloperSession(token);
    if (!user) return res.status(401).json({ error: 'Sign in with Discord to continue.' });
    try {
        if (await isDeveloperBanned(user.id)) return sendDeveloperBan(res);
        const sessionId = await developerSessions.track(token, user, req.get('User-Agent'));
        if (!sessionId) return res.status(401).json({ error: 'This session has ended. Sign in again.' });
        req.developerSessionId = sessionId;
    } catch {
        return res.status(503).json({ error: 'Access verification is unavailable.' });
    }
    req.developerUser = user;
    next();
}

async function requireDeveloperPremium(req, res, next) {
    try {
        if (!(await db.query(developerPremiumQuery, [req.developerUser.id])).rowCount) {
            return res.status(403).json({ error: 'Active Disc-Tools Premium is required.' });
        }
        next();
    } catch {
        res.status(503).json({ error: 'Access verification is unavailable.' });
    }
}

function developerIdentity(user) {
    const { id, username, global_name, avatar, discriminator } = user;
    const defaultAvatar = /^[0-9]{4}$/.test(discriminator) && discriminator !== '0000'
        ? Number(discriminator) % 5
        : Number((BigInt(id) >> 22n) % 6n);
    const avatarUrl = typeof avatar === 'string' && /^(a_)?[a-f0-9]{32}$/.test(avatar)
        ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.webp?size=64`
        : `https://cdn.discordapp.com/embed/avatars/${defaultAvatar}.png`;
    return { name: global_name || username, avatarUrl };
}

router.get('/developer-access', requireDeveloperSession, requireDeveloperPremium, (req, res) => {
    res.json(developerIdentity(req.developerUser));
});

router.get('/developer-account-access', requireDeveloperSession, async (req, res) => {
    try {
        const result = await db.query(developerPremiumQuery, [req.developerUser.id]);
        res.json({ ...developerIdentity(req.developerUser), portalAvailable: Boolean(result.rowCount) });
    } catch {
        res.status(503).json({ error: 'Access verification is unavailable.' });
    }
});

const developerPremiumQuery = `
    SELECT 1 FROM premium_users
    WHERE user_id = $1 AND active = true AND (expires_at IS NULL OR expires_at > NOW())
`;

router.get('/developer-tokens', requireDeveloperSession, requireDeveloperPremium, async (req, res) => {
    try {
        const userId = req.developerUser.id;
        const [result, restrictions] = await Promise.all([db.query(`
            SELECT EXISTS (${developerPremiumQuery}) AS can_create,
                COALESCE((
                    SELECT json_agg(token ORDER BY token.created_at DESC, token.id DESC)
                    FROM (
                        SELECT id::text AS id, name, created_at, expires_at, last_used_at, host(allowed_ip) AS allowed_ip,
                            ARRAY(SELECT host(ip) FROM unnest(COALESCE(allowed_ips,
                                array_remove(ARRAY[allowed_ip], NULL))) AS ip) AS allowed_ips,
                            COALESCE(expires_at <= NOW(), false) AS expired
                        FROM developer_api_tokens WHERE user_id = $1
                    ) AS token
                ), '[]'::json) AS tokens
        `, [userId]), developerRestrictions.getProfile(userId)]);
        const keyBlocks = new Map(restrictions.restricted_keys.map(key => [key.id, key.blocked_until]));
        const tokens = result.rows[0].tokens.map(token => {
            if (token.expired) return { ...token, status: 'expired', blocked_until: null };
            const keyBlock = keyBlocks.get(token.id);
            const accountBlock = restrictions.account_block_until;
            const blockedUntil = !accountBlock || (keyBlock && keyBlock > accountBlock) ? keyBlock : accountBlock;
            return {
                ...token,
                status: accountBlock ? 'blocked' : keyBlock ? 'temporarily_blocked' : 'active',
                blocked_until: blockedUntil || null
            };
        });
        res.json({ ...result.rows[0], tokens });
    } catch {
        res.status(503).json({ error: 'API tokens are temporarily unavailable.' });
    }
});

router.post('/developer-tokens', requireDeveloperSession, requireDeveloperPremium, async (req, res) => {
    if (req.get('Origin') !== DEVELOPER_ORIGIN) return res.sendStatus(403);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const days = req.body?.expiresInDays;
    const allowedIPs = tokenIPList(req.body);
    if (!allowedIPs) {
        return res.status(400).json({ error: 'Enter up to 32 valid IPv4 or IPv6 addresses.' });
    }
    if (!name || name.length > 64 || name.includes(String.fromCharCode(0))) {
        return res.status(400).json({ error: 'Enter a token name between 1 and 64 characters.' });
    }
    if (![7, 30, 90, 365, null].includes(days)) {
        return res.status(400).json({ error: 'Choose a valid expiration period.' });
    }

    const token = 'dt_' + crypto.randomBytes(32).toString('base64url');
    const digest = crypto.createHash('sha256').update(token).digest('hex');

    try {
        const result = await db.query(`
            WITH eligible AS (SELECT 1 WHERE EXISTS (${developerPremiumQuery})),
            inserted AS (
                INSERT INTO developer_api_tokens (user_id, token_hash, name, expires_at, allowed_ip, allowed_ips)
                SELECT $1, $2, $3, NOW() + $4::integer * INTERVAL '1 day', ($5::inet[])[1], $5::inet[]
                WHERE EXISTS (SELECT 1 FROM eligible)
                RETURNING id, created_at, expires_at
            )
            SELECT EXISTS (SELECT 1 FROM eligible) AS premium,
                (SELECT id::text FROM inserted) AS id,
                (SELECT created_at FROM inserted) AS created_at,
                (SELECT expires_at FROM inserted) AS expires_at
        `, [req.developerUser.id, digest, name, days, allowedIPs]);
        const { premium, id, created_at, expires_at } = result.rows[0];
        if (!premium) return res.status(403).json({ error: 'Active Disc-Tools Premium is required.' });
        res.status(201).json({ token, id, name, created_at, expires_at, allowed_ip: allowedIPs[0] ?? null, allowed_ips: allowedIPs });
    } catch {
        res.status(503).json({ error: 'API tokens are temporarily unavailable.' });
    }
});

router.patch('/developer-tokens', requireDeveloperSession, requireDeveloperPremium, async (req, res) => {
    if (req.get('Origin') !== DEVELOPER_ORIGIN) return res.sendStatus(403);
    const { id, expiresInDays } = req.body || {};
    if (typeof id !== 'string' || !/^[1-9][0-9]{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) {
        return res.status(400).json({ error: 'Select a valid token.' });
    }
    const allowedIPs = tokenIPList(req.body);
    if (!allowedIPs) {
        return res.status(400).json({ error: 'Enter up to 32 valid IPv4 or IPv6 addresses.' });
    }
    if (!['keep', 7, 30, 90, 365, null].includes(expiresInDays)) {
        return res.status(400).json({ error: 'Choose a valid expiration period.' });
    }
    try {
        const keepExpiry = expiresInDays === 'keep';
        const result = await db.query(`
            UPDATE developer_api_tokens
            SET allowed_ip = ($3::inet[])[1], allowed_ips = $3::inet[],
                expires_at = CASE WHEN $4::boolean THEN expires_at
                    ELSE NOW() + $5::integer * INTERVAL '1 day' END
            WHERE user_id = $1 AND id = $2
            RETURNING id::text AS id, name, created_at, expires_at, last_used_at,
                host(allowed_ip) AS allowed_ip,
                ARRAY(SELECT host(ip) FROM unnest(COALESCE(allowed_ips,
                    array_remove(ARRAY[allowed_ip], NULL))) AS ip) AS allowed_ips,
                COALESCE(expires_at <= NOW(), false) AS expired
        `, [req.developerUser.id, id, allowedIPs, keepExpiry, keepExpiry ? null : expiresInDays]);
        if (!result.rowCount) return res.status(404).json({ error: 'API token not found.' });
        res.json(result.rows[0]);
    } catch {
        res.status(503).json({ error: 'API tokens are temporarily unavailable.' });
    }
});

router.delete('/developer-tokens', requireDeveloperSession, requireDeveloperPremium, async (req, res) => {
    if (req.get('Origin') !== DEVELOPER_ORIGIN) return res.sendStatus(403);
    const id = req.body?.id;
    if (typeof id !== 'string' || !/^[1-9][0-9]{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) {
        return res.status(400).json({ error: 'Select a valid token.' });
    }
    try {
        await db.query('DELETE FROM developer_api_tokens WHERE user_id = $1 AND id = $2', [req.developerUser.id, id]);
        res.sendStatus(204);
    } catch {
        res.status(503).json({ error: 'API tokens are temporarily unavailable.' });
    }
});

const rateLimitMiddleware = require('../middleware/rateLimiter');
const { takeDeveloperTokenRequest, sendDeveloperLimit } = rateLimitMiddleware;
const developerRestrictions = require('../utils/developerRestrictions')(db);
const { cleanLink: cleanDeveloperLink, invalidLink } = require('./link-cleaner');

router.get('/developer-account', requireDeveloperSession, async (req, res) => {
    const { id, username, global_name, email, verified } = req.developerUser;
    try {
        const [restrictions, { rows: [premium] }] = await Promise.all([
            developerRestrictions.getProfile(id),
            db.query(`
                SELECT expires_at FROM premium_users
                WHERE user_id = $1 AND active = true AND (expires_at IS NULL OR expires_at > NOW())
                ORDER BY expires_at DESC NULLS FIRST LIMIT 1
            `, [id])
        ]);
        res.json({
            discord_id: id,
            username,
            name: global_name || username,
            email: email || null,
            email_verified: verified === true,
            premium: { active: Boolean(premium), expires_at: premium?.expires_at ?? null },
            ...restrictions
        });
    } catch {
        res.status(503).json({ error: 'Profile information is temporarily unavailable.' });
    }
});

async function runDeveloperTool(req, res, processBody, endpoint) {
    res.set('Cache-Control', 'no-store');
    if (req.hostname !== DEVELOPER_HOST) return res.sendStatus(404);
    const fromLocalProxy = normalizeTokenIP(req.socket.remoteAddress) === '127.0.0.1';
    const clientIP = fromLocalProxy && req.get('Host') === DEVELOPER_HOST
        ? normalizeTokenIP(req.get('X-Real-IP'))
        : null;
    const match = /^Bearer (dt_[A-Za-z0-9_-]{43})$/i.exec(req.get('Authorization') || '');
    if (!match) return res.status(401).json({ error: 'A valid API key is required.' });
    const started = performance.now();
    const digest = crypto.createHash('sha256').update(match[1]).digest('hex');
    const id = crypto.randomUUID();

    try {
        const { rows: [owner] } = await db.query(`
            SELECT token.id::text AS token_id, user_id, EXISTS (
                SELECT 1 FROM premium_users
                WHERE user_id = token.user_id AND active = true
                    AND (expires_at IS NULL OR expires_at > NOW())
            ) AS premium, EXISTS (
                SELECT 1 FROM blocked_users WHERE blocked_users.user_id = token.user_id
            ) AS banned
            FROM developer_api_tokens AS token
            WHERE token_hash = $1 AND (expires_at IS NULL OR expires_at > NOW())
                AND CASE
                    WHEN allowed_ips IS NULL THEN allowed_ip IS NULL OR allowed_ip = $2::inet
                    ELSE cardinality(allowed_ips) = 0 OR $2::inet = ANY(allowed_ips)
                END
        `, [digest, clientIP]);
        if (owner?.banned) return sendDeveloperBan(res);
        let exemptUser = null;
        if (owner && !owner.premium) {
            try {
                const member = await getDeveloperMember(owner.user_id);
                if (member.roles?.includes(DEVELOPER_NO_PREMIUM_ROLE)) exemptUser = owner.user_id;
            } catch (error) {
                if (error.response?.status !== 404 || error.response?.data?.code !== 10007) throw error;
            }
        }
        if (!owner || (!owner.premium && !exemptUser)) {
            return res.status(401).json({ error: 'A valid API key with API access and an allowed source IP is required.' });
        }
        let retryAfter = await developerRestrictions.activeBlock(owner.user_id, owner.token_id);
        if (!retryAfter && takeDeveloperTokenRequest(digest)) {
            retryAfter = await developerRestrictions.recordViolation(owner.user_id, owner.token_id);
        }
        if (retryAfter) {
            try {
                await db.query(`
                    INSERT INTO developer_api_requests (id, user_id, token_id, token_name, status, duration_ms, endpoint)
                    SELECT $1, user_id, id, name, 429, $2, $5
                    FROM developer_api_tokens
                    WHERE id = $3 AND user_id = $4
                `, [id, Math.round(performance.now() - started), owner.token_id, owner.user_id, endpoint]);
            } catch (error) {
                console.warn('[DEVELOPER API] Could not record rate-limited request:', error.code || 'database error');
            }
            res.set('X-Request-ID', id);
            return sendDeveloperLimit(res, retryAfter);
        }
        const { status, payload } = processBody(req.body);

        const result = await db.query(`
            WITH used AS (
                UPDATE developer_api_tokens AS token SET last_used_at = NOW()
                WHERE token_hash = $1 AND (expires_at IS NULL OR expires_at > NOW())
                    AND CASE
                        WHEN allowed_ips IS NULL THEN allowed_ip IS NULL OR allowed_ip = $5::inet
                        ELSE cardinality(allowed_ips) = 0 OR $5::inet = ANY(allowed_ips)
                    END
                    AND (token.user_id = $6::text OR EXISTS (
                        SELECT 1 FROM premium_users
                        WHERE user_id = token.user_id AND active = true
                            AND (expires_at IS NULL OR expires_at > NOW())
                    ))
                RETURNING id, user_id, name
            )
            INSERT INTO developer_api_requests (id, user_id, token_id, token_name, status, duration_ms, endpoint)
            SELECT $2, user_id, id, name, $3, $4, $7 FROM used
        `, [digest, id, status, Math.round(performance.now() - started), clientIP, exemptUser, endpoint]);
        if (!result.rowCount) return res.status(401).json({ error: 'A valid API key with API access and an allowed source IP is required.' });
        res.set('X-Request-ID', id).status(status).json({ ...payload, request_id: id });
    } catch {
        res.status(503).json({ error: 'The developer API is temporarily unavailable.' });
    }
}

router.post('/developer-link-cleaner', (req, res) => runDeveloperTool(req, res, body => {
    try {
        return { status: 200, payload: cleanDeveloperLink(body?.url, undefined, { recursive: body?.recursive !== false }) };
    } catch {
        return { status: 400, payload: { error: invalidLink } };
    }
}, 'POST /api/v1/link-cleaner'));

router.post('/developer-link-cleaner-batch', (req, res) => runDeveloperTool(req, res, body => {
    const urls = body?.urls;
    if (!Array.isArray(urls) || urls.length < 1 || urls.length > 20) {
        return { status: 400, payload: { error: 'Provide between 1 and 20 URLs.' } };
    }
    const results = urls.map(url => {
        try {
            return { status: 200, ...cleanDeveloperLink(url, undefined, { recursive: body?.recursive !== false }) };
        } catch {
            return { status: 400, error: invalidLink };
        }
    });
    return { status: 200, payload: { results } };
}, 'POST /api/v1/link-cleaner/batch'));

router.post('/developer-discord-timestamp', (req, res) => runDeveloperTool(req, res, body => {
    const { datetime, style = 'f' } = body || {};
    let timestamp = body?.timestamp;
    if (timestamp === undefined && typeof datetime === 'string' &&
        /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.][0-9]{3})?Z$/.test(datetime)) {
        const date = new Date(datetime);
        const normalized = datetime.length === 20 ? datetime.replace('Z', '.000Z') : datetime;
        if (Number.isFinite(date.getTime()) && date.toISOString() === normalized) {
            timestamp = Math.floor(date.getTime() / 1000);
        }
    }
    if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 253402300799 ||
        !['t', 'T', 'd', 'D', 'f', 'F', 'R'].includes(style)) {
        return { status: 400, payload: { error: 'Provide a UTC datetime or Unix timestamp in seconds and a valid Discord style.' } };
    }
    return { status: 200, payload: { timestamp, style, markup: `<t:${timestamp}:${style}>` } };
}, 'POST /api/v1/discord/timestamp'));

router.get('/developer-status', async (req, res) => {
    if (req.hostname !== DEVELOPER_HOST) return res.sendStatus(404);
    res.set('Cache-Control', 'no-store');
    const login = Boolean(CLIENT_ID && CLIENT_SECRET && DEVELOPER_JWT_SECRET);
    let premium = false;
    try {
        await db.query(developerPremiumQuery, ['0']);
        premium = true;
    } catch {
        // Report availability only.
    }
    res.status(login && premium ? 200 : 503).json({ login, premium });
});

const DEVELOPER_LOG_PAGE_SIZE = 50;
const developerActivityFilter = (referenceTime = 'NOW()') => `
                FROM developer_api_requests
                WHERE user_id = $1 AND created_at >= ${referenceTime} - $2::int * INTERVAL '1 hour'
                    AND ($3::text IS NULL OR token_id::text = $3)
                    AND (NOT $4::boolean OR status >= 400)
                    AND ($5::text IS NULL OR (created_at AT TIME ZONE 'UTC')::date::text = $5)
`;
const developerActivityKeys = `
                SELECT DISTINCT ON (id) id::text AS id, name FROM (
                    SELECT id, name, created_at FROM developer_api_tokens WHERE user_id = $1
                    UNION ALL
                    SELECT token_id, token_name, created_at FROM developer_api_requests
                    WHERE user_id = $1 AND created_at >= NOW() - INTERVAL '30 days'
                ) AS available ORDER BY id, created_at DESC
`;

function readDeveloperLogCursor(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,220}$/.test(value)) return null;
    try {
        const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
        const isTime = time => typeof time === 'string' &&
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(time) &&
            Number.isFinite(Date.parse(time));
        if (!isTime(cursor?.time) || (cursor.asOf !== undefined && !isTime(cursor.asOf)) ||
            typeof cursor.id !== 'string' ||
            !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(cursor.id)) return null;
        return cursor;
    } catch {
        return null;
    }
}

async function listDeveloperLogPage(req, res, filters) {
    const cursor = req.query.cursor === undefined ? null : readDeveloperLogCursor(req.query.cursor);
    if (!cursor && req.query.cursor !== undefined) {
        return res.status(400).json({ error: 'Invalid request log cursor.' });
    }
    const referenceTime = 'COALESCE($9::timestamptz, NOW())';
    const [logsResult, keysResult] = await Promise.all([
        db.query(`
            SELECT id, token_name, created_at, status, duration_ms, endpoint,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
                to_char(${referenceTime} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS snapshot_time
                ${cursor ? '' : ', COUNT(*) OVER()::int AS total_count'}
            ${developerActivityFilter(referenceTime)}
                AND created_at <= ${referenceTime}
                AND ($6::timestamptz IS NULL OR (created_at, id) < ($6::timestamptz, $7::uuid))
            ORDER BY created_at DESC, id DESC
            LIMIT $8
        `, [...filters, cursor?.time ?? null, cursor?.id ?? null, DEVELOPER_LOG_PAGE_SIZE + 1, cursor?.asOf ?? null]),
        cursor ? null : db.query(developerActivityKeys, [filters[0]])
    ]);
    const rows = logsResult.rows.slice(0, DEVELOPER_LOG_PAGE_SIZE);
    const last = rows.at(-1);
    const nextCursor = logsResult.rows.length > DEVELOPER_LOG_PAGE_SIZE
        ? Buffer.from(JSON.stringify({ time: last.cursor_time, id: last.id, asOf: last.snapshot_time })).toString('base64url')
        : null;
    res.json({
        logs: rows.map(({ cursor_time, snapshot_time, total_count, ...log }) => log),
        nextCursor,
        ...(keysResult && { keys: keysResult.rows, totalCount: rows[0]?.total_count ?? 0 })
    });
}

router.get('/developer-usage', requireDeveloperSession, requireDeveloperPremium, async (req, res) => {
    const hours = { '1d': 24, '7d': 168, '30d': 720 }[req.query.period || '7d'];
    const key = req.query.key || null;
    if (!Number.isInteger(hours) || (key !== null && (typeof key !== 'string' || !/^[1-9][0-9]{0,18}$/.test(key)))) {
        return res.status(400).json({ error: 'Invalid usage filters.' });
    }
    const day = req.query.day || null;
    if (day !== null && (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day))) {
        return res.status(400).json({ error: 'Invalid activity day.' });
    }
    const failuresOnly = req.query.status === 'failed';
    try {
        const filters = [req.developerUser.id, hours, key, failuresOnly, day];
        if (req.query.view === 'logs') return await listDeveloperLogPage(req, res, filters);
        const result = await db.query(`
            WITH filtered AS (
                SELECT id, token_name, created_at, status, duration_ms, endpoint
                ${developerActivityFilter()}
            ), daily AS (
                SELECT (created_at AT TIME ZONE 'UTC')::date::text AS day,
                    COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status >= 400)::int AS failed
                FROM filtered GROUP BY 1 ORDER BY 1 DESC
            ), recent AS (
                SELECT * FROM filtered ORDER BY created_at DESC, id DESC LIMIT 100
            ), keys AS (
                ${developerActivityKeys}
            )
            SELECT COALESCE((SELECT json_agg(daily ORDER BY day DESC) FROM daily), '[]') AS daily,
                COALESCE((SELECT json_agg(recent ORDER BY created_at DESC, id DESC) FROM recent), '[]') AS logs,
                COALESCE((SELECT json_agg(keys ORDER BY name, id) FROM keys), '[]') AS keys
        `, filters);
        res.json(result.rows[0]);
    } catch {
        res.status(503).json({ error: 'API activity is temporarily unavailable.' });
    }
});

router.get('/developer-sessions', requireDeveloperSession, async (req, res) => {
    try {
        const sessions = await developerSessions.list(req.developerUser.id, req.developerSessionId);
        res.json({ sessions });
    } catch {
        res.status(503).json({ error: 'Sessions are temporarily unavailable.' });
    }
});

router.delete('/developer-sessions', requireDeveloperSession, async (req, res) => {
    if (req.get('Origin') !== DEVELOPER_ORIGIN) return res.sendStatus(403);
    const id = req.body?.id;
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        return res.status(400).json({ error: 'Invalid session.' });
    }
    if (id.toLowerCase() === req.developerSessionId) {
        return res.status(409).json({ error: 'Use Sign out to end your current session.' });
    }
    try {
        if (!await developerSessions.revoke(req.developerUser.id, id)) return res.sendStatus(404);
        res.sendStatus(204);
    } catch {
        res.status(503).json({ error: 'The session could not be revoked. Try again.' });
    }
});

router.post('/developer-logout', async (req, res) => {
    if (req.hostname !== DEVELOPER_HOST) return res.sendStatus(404);
    res.set('Cache-Control', 'private, no-store');
    if (req.get('Origin') !== DEVELOPER_ORIGIN) return res.sendStatus(403);
    const token = req.cookies[DEVELOPER_SESSION];
    const user = verifyDeveloperSession(token);
    if (user) {
        try {
            const sessionId = await developerSessions.track(token, user, req.get('User-Agent'));
            if (sessionId) await developerSessions.revoke(user.id, sessionId);
        } catch {
            return res.status(503).json({ error: 'Sign-out failed. Try again.' });
        }
    }
    res.clearCookie(DEVELOPER_SESSION, DEVELOPER_COOKIE);
    res.json({ success: true });
});

// --- Get Current User ---
router.get('/me', rateLimitMiddleware, async (req, res) => {
    const token = req.cookies[COOKIES.token];
    const sessionId = req.cookies[COOKIES.sessionId];
    if (!token) return res.json({ authenticated: false });
    if (!sessionId) return res.status(401).json({ authenticated: false });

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
            return res.status(401).json({ authenticated: false });
        }
        const { accessToken, ...safeUser } = decoded;
        res.json({ authenticated: true, user: safeUser });
    } catch (err) {
        res.status(401).json({ authenticated: false });
    }
});

// --- Fresh user data from Discord (Nitro detection etc.) ---
router.get('/me/refresh', rateLimitMiddleware, async (req, res) => {
    const token = req.cookies[COOKIES.token];
    const sessionId = req.cookies[COOKIES.sessionId];
    if (!token) return res.json({ authenticated: false });
    if (!sessionId) return res.status(401).json({ authenticated: false });

    try {
        const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });

        const session = await db.query(
            `SELECT 1
               FROM admin_sessions
              WHERE session_id = $1
                AND user_id = $2
                AND revoked IS NOT TRUE
                AND created_at > NOW() - INTERVAL '7 days'`,
            [sessionId, decoded.id]
        );
        if (session.rows.length === 0) {
            return res.status(401).json({ authenticated: false });
        }

        const authTime = Number(decoded.auth_time || decoded.iat || 0);
        const maxLifetime = 7 * 24 * 60 * 60;
        if (!authTime || (Math.floor(Date.now() / 1000) - authTime) > maxLifetime) {
            return res.status(401).json({ authenticated: false });
        }

        const fresh = { ...decoded };
        const at = req.cookies[COOKIES.discordAt];

        if (at) {
            try {
                const userRes = await axios.get('https://discord.com/api/v10/users/@me', {
                    headers: { Authorization: `Bearer ${at}` },
                    timeout: 5000
                });
                const u = userRes.data;
                fresh.premium_type = u.premium_type ?? 0;
                fresh.mfa_enabled = u.mfa_enabled ?? false;
                fresh.public_flags = u.public_flags ?? 0;
                fresh.avatar = u.avatar ?? fresh.avatar;
                fresh.global_name = u.global_name ?? fresh.global_name;
                fresh.banner = u.banner ?? fresh.banner;
                fresh.accent_color = u.accent_color ?? fresh.accent_color;
                if ('email' in u) fresh.email = u.email;
                if ('verified' in u) fresh.verified = u.verified;
                if ('avatar_decoration_data' in u) {
                    fresh.avatar_decoration_data = u.avatar_decoration_data;
                }
            } catch (err) {
                console.warn('[AUTH] OAuth refresh failed:', err.message);
            }

            async function fetchProfile(token, type) {
                try {
                    const profileRes = await axios.get(`https://discord.com/api/v9/users/${fresh.id}/profile`, {
                        headers: { Authorization: `${type} ${token}` },
                        timeout: 5000
                    });
                    /* badges removed from JWT - too large for cookie */
                    const userProfile = profileRes.data.user_profile;
                    if (userProfile) {
                        fresh.bio = userProfile.bio || fresh.bio || null;
                        if (userProfile.pronouns) {
                            fresh.pronouns = userProfile.pronouns;
                        }
                    }
                    return true;
                } catch (e) {
                    return false;
                }
            }

            if (!await fetchProfile(at, 'Bearer')) {
                if (BOT_TOKEN) {
                    console.log('[AUTH] Profile endpoint failed with OAuth, trying bot token...');
                    await fetchProfile(BOT_TOKEN, 'Bot');
                }
            }
        }

        // Fetch guild member info (nickname, roles, boost)
        if (BOT_TOKEN && fresh.id) {
            try {
                const memberRes = await axios.get(
                    `https://discord.com/api/v10/guilds/${GUILD_ID}/members/${fresh.id}`,
                    { headers: { Authorization: `Bot ${BOT_TOKEN}` }, timeout: 5000 }
                );
                const m = memberRes.data;
                console.log('[AUTH] Guild member fetch OK:', JSON.stringify({ nick: m.nick, roles: m.roles }));
                if (!fresh.premium_type && m.premium_since) {
                    fresh.premium_type = 2;
                }
                fresh.guild_nick = m.nick || null;
                fresh.guild_roles = m.roles || [];
                fresh.guild_joined_at = m.joined_at || null;
                fresh.guild_avatar = m.avatar || null;

                if (m.roles && m.roles.length > 0) {
                    try {
                        const rolesRes = await axios.get(
                            `https://discord.com/api/v10/guilds/${GUILD_ID}/roles`,
                            { headers: { Authorization: `Bot ${BOT_TOKEN}` }, timeout: 5000 }
                        );
                        const roleMap = {};
                        rolesRes.data.forEach(r => {
                            if (r.id === GUILD_ID) return;
                            roleMap[r.id] = r.name;
                        });
                        const myRoles = m.roles.map(id => roleMap[id]).filter(Boolean);
                        fresh.guild_high_role = myRoles[0] || null;
                    } catch (roleErr) {
                        console.warn('[AUTH] Role name fetch failed:', roleErr.message);
                    }
                }
            } catch (err) {
                if (err.response?.status !== 404) {
                    console.warn('[AUTH] Bot member check failed:', err.message);
                }
            }
        }

        // Update JWT cookie with fresh data
        const { accessToken, iat, exp, guild_role_data, profile_badges, ...safeUser } = fresh;
        const newToken = jwt.sign({ ...safeUser, auth_time: authTime }, JWT_SECRET, { expiresIn: '7d', algorithm: 'HS256' });
        res.cookie(COOKIES.token, newToken, {
            httpOnly: true,
            secure: true,
            sameSite: 'lax',
            path: '/',
            maxAge: 7 * 24 * 60 * 60 * 1000
        });
        res.json({ authenticated: true, user: safeUser });
    } catch (err) {
        res.json({ authenticated: false });
    }
});

// --- Logout (POST - used by dashboard frontend) ---
router.post('/logout', async (req, res) => {
    const sid = req.cookies[COOKIES.sessionId];
    if (sid) {
        try {
            await db.query(`UPDATE admin_sessions SET revoked = true WHERE session_id = $1`, [sid]);
        } catch (e) {}
    }
    clearAuthCookies(res, req);
    res.json({ success: true });
});

// --- Logout ---
function isSameSiteLogout(req) {
    const site = req.get('sec-fetch-site');
    if (site) return site === 'same-origin' || site === 'none';
    const referer = req.get('referer');
    if (!referer) return false;
    try {
        return new URL(referer).origin === `${req.protocol}://${req.get('host')}`;
    } catch {
        return false;
    }
}

router.get('/logout', async (req, res) => {
    if (!isSameSiteLogout(req)) return res.status(403).send('Cross-site logout blocked');
    const sid = req.cookies[COOKIES.sessionId];
    if (sid) {
        try {
            await db.query(`UPDATE admin_sessions SET revoked = true WHERE session_id = $1`, [sid]);
        } catch (e) {}
    }
    clearAuthCookies(res, req);
    res.redirect('/');
});

// --- Lightweight guild profile data (roles, badges) - separate from JWT cookie ---
router.get('/guild-profile', async (req, res) => {
    const session = await resolveSession(req);
    if (!session.user) return res.json({ ok: false });
    const decoded = session.user;

    try {
        const result = { ok: true, guild_nick: null, guild_roles: [], guild_role_data: [], profile_badges: [] };

        const at = req.cookies[COOKIES.discordAt];
        if (at) {
            try {
                const profileRes = await axios.get(`https://discord.com/api/v9/users/${decoded.id}/profile`, {
                    headers: { Authorization: `Bearer ${at}` },
                    timeout: 5000
                });
                if (profileRes.data.badges) {
                    result.profile_badges = profileRes.data.badges;
                }
            } catch (_) {
                if (BOT_TOKEN) {
                    try {
                        const profileRes = await axios.get(`https://discord.com/api/v9/users/${decoded.id}/profile`, {
                            headers: { Authorization: `Bot ${BOT_TOKEN}` },
                            timeout: 5000
                        });
                        if (profileRes.data.badges) {
                            result.profile_badges = profileRes.data.badges;
                        }
                    } catch (_) {}
                }
            }
        }

        if (BOT_TOKEN && decoded.id) {
            try {
                const memberRes = await axios.get(
                    `https://discord.com/api/v10/guilds/${GUILD_ID}/members/${decoded.id}`,
                    { headers: { Authorization: `Bot ${BOT_TOKEN}` }, timeout: 5000 }
                );
                const m = memberRes.data;
                result.guild_nick = m.nick || null;
                result.guild_roles = m.roles || [];

                if (m.roles && m.roles.length > 0) {
                    const rolesRes = await axios.get(
                        `https://discord.com/api/v10/guilds/${GUILD_ID}/roles`,
                        { headers: { Authorization: `Bot ${BOT_TOKEN}` }, timeout: 5000 }
                    );
                    const roleMap = {};
                    rolesRes.data.forEach(r => {
                        if (r.id === GUILD_ID) return;
                        roleMap[r.id] = {
                            name: r.name,
                            color: r.color ? `#${r.color.toString(16).padStart(6, '0')}` : null,
                            position: r.position
                        };
                    });
                    result.guild_role_data = m.roles
                        .map(id => roleMap[id])
                        .filter(Boolean)
                        .sort((a, b) => b.position - a.position);
                }
            } catch (_) {}
        }

        res.json(result);
    } catch (_) {
        res.json({ ok: false });
    }
});

router.validateReturnTo = validateReturnTo;
module.exports = router;
