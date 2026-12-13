const { getClientIp, getRateLimitKey } = require('../utils/clientIp');

const developerLimits = new Map();
const DEVELOPER_WINDOW = 60_000;

function rateLimitDeveloperStatus(req, res, next) {
    const retryAfter = takeDeveloperRequest(`ip:${getRateLimitKey(req)}:status`, 60, true);
    return retryAfter ? sendDeveloperLimit(res, retryAfter) : next();
}

function takeDeveloperRequest(key, max, burst) {
    const now = Date.now();
    const entry = developerLimits.get(key);
    let retryAt = entry?.retryAt || 0;

    if (retryAt <= now) {
        const hits = (entry?.hits || []).filter(time => now - time < DEVELOPER_WINDOW);
        if (hits.length < max && !(burst && hits.at(-11) > now - 2000)) {
            hits.push(now);
            developerLimits.set(key, { hits, expiresAt: now + DEVELOPER_WINDOW });
            return 0;
        }
        retryAt = now + DEVELOPER_WINDOW;
        developerLimits.set(key, { retryAt, expiresAt: retryAt });
    }

    return Math.ceil((retryAt - now) / 1000);
}

function sendDeveloperLimit(res, retryAfterSeconds) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({ error: 'Too many requests', retryAfterSeconds });
}

const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW = 60 * 1000;
const MAX_REQUESTS = 120;
const IPV6_PREFIX_MULTIPLIER = 8;

const PATH_LIMITS = [
    { tier: 'auth', paths: ['/api/auth/login', '/api/auth/callback', '/api/auth/logout'], max: 10, window: 60 * 1000 },
    { tier: 'lookup', paths: ['/api/guilds', '/api/users', '/api/security'], max: 30, window: 60 * 1000 },
    { tier: 'collectibles', paths: ['/api/collectibles'], max: 10, window: 60 * 1000 },
    { tier: 'topgg', paths: ['/api/topgg/webhook'], max: 30, window: 60 * 1000 },
    { tier: 'username-history', paths: ['/api/username-history'], max: 10, window: 60 * 1000 },
    { tier: 'user-lookup', paths: ['/api/user-lookup', '/api/server-lookup', '/api/invite-lookup', '/api/alt-lookup', '/api/fake-lookup'], max: 10, window: 60 * 1000 },
    { tier: 'plugin', paths: ['/api/plugin'], max: 10, window: 60 * 1000 },
    { tier: 'webhook-manager', paths: ['/api/webhook-manager'], max: 20, window: 60 * 1000 },
];

function getLimitConfig(path) {
    for (const cfg of PATH_LIMITS) {
        if (cfg.paths.some(p => path === p || path.startsWith(p + '/') || path.startsWith(p))) {
            return cfg;
        }
    }
    return { tier: 'default', max: MAX_REQUESTS, window: RATE_LIMIT_WINDOW };
}

const CLEANUP_INTERVAL = 5 * 60 * 1000;
setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of developerLimits) {
        if (entry.expiresAt <= now) developerLimits.delete(key);
    }
    for (const [key, timestamps] of rateLimitMap.entries()) {
        const valid = timestamps.filter(t => now - t < RATE_LIMIT_WINDOW * 2);
        if (valid.length === 0) {
            rateLimitMap.delete(key);
        } else {
            rateLimitMap.set(key, valid);
        }
    }
}, CLEANUP_INTERVAL).unref();

// Redis-backed rate limiting with in-memory fallback
let redisClient = null;
let redisReady = false;
try {
    const Redis = require('ioredis');
    redisClient = new Redis({
        host: '127.0.0.1',
        port: 6379,
        password: process.env.REDIS_PASSWORD || undefined,
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectTimeout: 1000,
        commandTimeout: 1000,
        retryStrategy: () => null
    });
    let reconnectTimer = null;
    const scheduleReconnect = () => {
        if (reconnectTimer || redisReady) return;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (redisReady || !['close', 'end'].includes(redisClient.status)) return;
            redisClient.connect().catch(() => { redisReady = false; });
        }, 2000);
        reconnectTimer.unref?.();
    };
    redisClient.on('ready', () => {
        redisReady = true;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
    });
    redisClient.on('error', () => {
        if (!['ready', 'connect', 'connecting'].includes(redisClient.status)) {
            redisReady = false;
            scheduleReconnect();
        }
    });
    redisClient.on('close', () => { redisReady = false; scheduleReconnect(); });
    // Try to connect but don't block startup
    redisClient.connect().catch(() => { redisReady = false; });
} catch (e) {
    console.warn('[RATE_LIMIT] Redis not available, using in-memory fallback:', e.message);
}

async function rateLimitMiddleware(req, res, next) {
    if (req.hostname === 'developers.disc-tools.de') {
        const path = req.path.toLowerCase().replace(/\/$/, '');
        if (path === '/api/auth/developer-status') return rateLimitDeveloperStatus(req, res, next);
    }

    const ip = getClientIp(req);
    const exactKey = ip;
    const prefixKey = getRateLimitKey(req);
    // Express routing is case-insensitive and ignores trailing slashes. Normalize
    // before selecting a tier and bucket so /API/... cannot bypass a stricter cap.
    const normalizedPath = req.path.toLowerCase().replace(/\/+$/, '') || '/';
    const config = getLimitConfig(normalizedPath);
    const MAX_MEMORY_BUCKETS = 10000;

    const now = Date.now();
    const buckets = [{ key: exactKey, max: config.max }];
    if (prefixKey !== exactKey) {
        buckets.push({ key: prefixKey, max: config.max * IPV6_PREFIX_MULTIPLIER });
    }

    for (const bucket of buckets) {
        const mapKey = `ratelimit:${bucket.key}:${config.tier}`;
        if (!rateLimitMap.has(mapKey)) {
            if (rateLimitMap.size >= MAX_MEMORY_BUCKETS) {
                let removed = 0;
                for (const key of rateLimitMap.keys()) {
                    rateLimitMap.delete(key);
                    if (++removed >= 1000) break;
                }
            }
            rateLimitMap.set(mapKey, []);
        }
        const timestamps = rateLimitMap.get(mapKey).filter(t => now - t < config.window);
        let memoryCount;
        if (timestamps.length >= bucket.max) {
            memoryCount = bucket.max + 1;
        } else {
            timestamps.push(now);
            memoryCount = timestamps.length;
        }
        rateLimitMap.set(mapKey, timestamps);

        if (redisClient && redisReady) {
            try {
                const count = await redisClient.incr(mapKey);
                if (count === 1) {
                    await redisClient.pexpire(mapKey, config.window);
                }
                const effectiveCount = Math.max(count, memoryCount);
                if (effectiveCount > bucket.max) {
                    const ttl = await redisClient.pttl(mapKey);
                    const retryAfter = Math.ceil((ttl > 0 ? ttl : config.window) / 1000);
                    console.warn(`[SECURITY] Rate limit (Redis) exceeded by IP: ${ip} on ${req.method} ${req.path} (${effectiveCount}/${bucket.max})`);
                    res.setHeader('Retry-After', String(retryAfter));
                    return res.status(429).json({
                        error: 'Too many requests',
                        retryAfterSeconds: retryAfter
                    });
                }
                continue;
            } catch (e) {
                console.warn('[RATE_LIMIT] Redis error, fallback to memory:', e.message);
            }
        }

        if (memoryCount > bucket.max) {
            const retryAfter = Math.ceil((timestamps[0] + config.window - now) / 1000);
            console.warn(`[SECURITY] Rate limit (memory) exceeded by IP: ${ip} on ${req.method} ${req.path} (${memoryCount}/${bucket.max})`);
            res.setHeader('Retry-After', String(retryAfter));
            return res.status(429).json({
                error: 'Too many requests',
                retryAfterSeconds: retryAfter
            });
        }
    }

    next();
}

module.exports = rateLimitMiddleware;
module.exports.takeDeveloperTokenRequest = digest => takeDeveloperRequest(`token:${digest}`, 60, true);
module.exports.sendDeveloperLimit = sendDeveloperLimit;
