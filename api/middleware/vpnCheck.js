const axios = require('axios');
const db = require('../db');
const { hashIP, hashIPLegacy } = require('../utils/ip');
const { getClientIp, getIpPrefix } = require('../utils/clientIp');
const { resolveSession } = require('./auth');

const vpnCache = new Map();
const CACHE_TTL_VPN = 5 * 60 * 1000;
const CACHE_TTL_CLEAN = 30 * 60 * 1000;

const EXCLUDED_PATHS = [
    '/security/vpn-check',
    '/security/ban-check',
    '/auth/login',
    '/auth/callback',
    '/auth/logout',
    '/auth/me',
    '/team',
    '/announcements',
    '/stats/track',
    '/stats/popular',
    '/track/view',
    '/partners',
    '/profiles',
    '/username-history/eligibility',
    '/username-history/stats',
    '/user-lookup/eligibility',
    '/username-history/optout',
    '/username-history/optout/status',
    '/admin',
    '/guilds'
];

function isExcluded(path) {
    return EXCLUDED_PATHS.some(p => path === p || path.startsWith(p + '/'));
}

// Strict IP chars only (blocks query/path injection into the proxycheck URL).
function isSafeIp(ip) {
    return typeof ip === 'string' && ip.length > 0 && ip.length <= 45 && /^[0-9a-fA-F.:]+$/.test(ip);
}

async function checkVpn(ip) {
    const cached = vpnCache.get(ip);
    if (cached) {
        const age = Date.now() - cached.timestamp;
        const ttl = cached.isVpn ? CACHE_TTL_VPN : CACHE_TTL_CLEAN;
        if (age < ttl) return cached;
        vpnCache.delete(ip);
    }

    if (ip === '::1' || ip === '127.0.0.1' || ip.startsWith('192.168.') || ip.startsWith('10.')) {
        const result = { isVpn: false, type: 'Local' };
        vpnCache.set(ip, { ...result, timestamp: Date.now() });
        return result;
    }

    if (!isSafeIp(ip)) {
        return { isVpn: false, type: 'Unknown', error: 'Invalid IP' };
    }

    try {
        const key = process.env.PROXYCHECK_API_KEY;
        if (!key) {
            console.error('[VPN] PROXYCHECK_API_KEY missing - aborting VPN check');
            return { isVpn: false, type: 'Unknown', error: 'No API key' };
        }
        const response = await axios.get(`https://proxycheck.io/v2/${ip}?vpn=1&asn=1&key=${key}`, { timeout: 3000 });
        const data = response.data;

        if (data.status !== 'ok') {
            return { isVpn: false, type: 'Unknown', error: 'API Status Error' };
        }

        const ipData = data[ip];
        if (!ipData) {
            return { isVpn: false, type: 'Unknown', error: 'IP not found' };
        }

        const isVpn = ipData.proxy === 'yes' || ipData.type === 'VPN' || ipData.type === 'Proxy' || ipData.type === 'Hosting';
        const result = { isVpn, type: ipData.type || 'Unknown', provider: ipData.provider || 'Unknown' };

        vpnCache.set(ip, { ...result, timestamp: Date.now() });
        return result;
    } catch (err) {
        console.error(`[VPN MIDDLEWARE] Check failed for ${ip}:`, err.message);
        return { isVpn: false, type: 'Unknown', error: 'Fetch failed' };
    }
}

function getBanHashes(ip) {
    const prefix = getIpPrefix(ip);
    return [...new Set([hashIP(prefix), hashIPLegacy(prefix), hashIP(ip), hashIPLegacy(ip)])];
}

async function checkIpBanned(req, res, next) {
    const ip = getClientIp(req);
    if (ip === '::1' || ip === '127.0.0.1') return next();

    const hashes = getBanHashes(ip);
    const params = hashes.map((_, index) => `$${index + 1}`).join(', ');

    try {
        const result = await db.query(
            `SELECT user_id FROM blocked_ips WHERE ip_hash IN (${params}) LIMIT 1`,
            hashes
        );
        if (result.rows.length > 0) {
            console.warn(`[IP BANNED] ${req.method} ${req.path} from ${ip} (user ${result.rows[0].user_id})`);
            return res.status(403).json({
                error: 'Access denied',
                detail: 'Your IP address has been banned.'
            });
        }
    } catch (err) {
        console.error('[IP BAN CHECK] DB error:', err.message);
    }

    next();
}

async function vpnMiddleware(req, res, next) {
    if (isExcluded(req.path)) return next();

    // Check IP ban first (applies to everyone, even logged-in)
    const ip = getClientIp(req);
    if (ip !== '::1' && ip !== '127.0.0.1') {
        const hashes = getBanHashes(ip);
        const params = hashes.map((_, index) => `$${index + 1}`).join(', ');
        try {
            const banResult = await db.query(
                `SELECT user_id FROM blocked_ips WHERE ip_hash IN (${params}) LIMIT 1`,
                hashes
            );
            if (banResult.rows.length > 0) {
                console.warn(`[IP BANNED] ${req.method} ${req.path} from ${ip} (user ${banResult.rows[0].user_id})`);
                return res.status(403).json({
                    error: 'Access denied',
                    detail: 'Your IP address has been banned.'
                });
            }
        } catch (err) {
            console.error('[IP BAN CHECK] DB error:', err.message);
        }
    }

    // Public read-only Christmas endpoints: leaderboard + player stats are
    // shown to logged-out visitors, so flagged/VPN IPs must not 403 them.
    // IP-ban check above still applies; start/submit stay protected.
    if (req.method === 'GET' && /^\/christmas\/(leaderboard|player\/)/.test(req.path)) return next();

    // Plugin API: the route itself requires a valid developer API key,
    // so skip the VPN check (IP bans above still apply). Without this,
    // plugin users on a VPN - and keyless requests, which should get a
    // clean 401 - are blocked here because they have no session cookie.
    if (/^\/plugin\//i.test(req.path)) return next();

    // Authenticated users skip VPN check - EXCEPT for /verify (must be without VPN)
    if (!req.path.startsWith('/verify')) {
        const session = await resolveSession(req);
        if (session.user) return next();
    }

    const result = await checkVpn(ip);

    if (result.isVpn) {
        // Special message for verify endpoints
        const isVerify = req.path.startsWith('/verify');
        console.warn(`[VPN BLOCKED] ${req.method} ${req.path} from ${ip} (${result.type})${isVerify ? ' [VERIFY]' : ''}`);
        return res.status(403).json({
            error: 'VPN/Proxy access restricted',
            detail: isVerify
                ? `${result.type} detected from your IP. Verification must be done without VPN/Proxy. Please disable your VPN and try again.`
                : `${result.type} detected from your IP. Log in with Discord to bypass.`
        });
    }

    next();
}

module.exports = vpnMiddleware;
