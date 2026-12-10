const express = require('express');
const router = express.Router();

const DISCORD_API = 'https://discord.com/api/v10';
const REQUEST_TIMEOUT_MS = 10000;
const MAX_CONTENT_LENGTH = 2000;
const MAX_USERNAME_LENGTH = 80;
const MAX_EMBEDS = 10;
const MAX_EMBED_JSON_LENGTH = 6000;

const WEBHOOK_HOSTS = new Set([
    'discord.com',
    'discordapp.com',
    'canary.discord.com',
    'canary.discordapp.com',
    'ptb.discord.com',
    'ptb.discordapp.com'
]);

function parseWebhookUrl(raw) {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 500) return null;

    let parsed;
    try {
        parsed = new URL(raw.trim());
    } catch (e) {
        return null;
    }

    if (parsed.protocol !== 'https:') return null;
    if (!WEBHOOK_HOSTS.has(parsed.hostname.toLowerCase())) return null;

    const match = parsed.pathname.match(/^\/api\/(?:v\d+\/)?webhooks\/(\d{17,20})\/([A-Za-z0-9_.-]{20,200})\/?$/);
    if (!match) return null;

    return {
        id: match[1],
        token: match[2]
    };
}

async function discordRequest(webhook, options, wait = false) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const url = `${DISCORD_API}/webhooks/${encodeURIComponent(webhook.id)}/${encodeURIComponent(webhook.token)}${wait ? '?wait=true' : ''}`;

    try {
        const response = await fetch(url, {
            ...options,
            signal: controller.signal,
            redirect: 'error',
            headers: {
                'User-Agent': 'Disc-Tools/1.0 (+https://disc-tools.de)',
                ...(options.headers || {})
            }
        });

        let data = null;
        try {
            data = await response.json();
        } catch (e) {
            data = null;
        }

        return { response, data };
    } finally {
        clearTimeout(timer);
    }
}

function discordError(status, data) {
    if (status === 401) return 'Invalid webhook URL or token.';
    if (status === 403) return 'Discord denied access to this webhook.';
    if (status === 404) return 'Webhook not found. It may have been deleted.';
    if (status === 429) return 'Discord rate limit reached. Please try again in a moment.';
    if (data && typeof data.message === 'string' && data.message) {
        return 'Discord rejected the request: ' + data.message;
    }
    return 'Discord request failed (HTTP ' + status + ').';
}

function isValidHttpUrl(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false;
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch (e) {
        return false;
    }
}

function getWebhookFromBody(req) {
    return parseWebhookUrl(req.body && req.body.url);
}

router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

// --- Load webhook info ---
router.post('/info', async (req, res) => {
    const webhook = getWebhookFromBody(req);
    if (!webhook) {
        return res.status(400).json({ error: 'Invalid webhook URL. Paste the full URL from Discord.' });
    }

    try {
        const { response, data } = await discordRequest(webhook, { method: 'GET' });

        if (!response.ok) {
            return res.status(response.status).json({ error: discordError(response.status, data) });
        }

        res.json({
            webhook: {
                id: data.id,
                name: data.name || null,
                avatar: data.avatar || null,
                channel_id: data.channel_id || null,
                guild_id: data.guild_id || null,
                application_id: data.application_id || null,
                type: data.type != null ? data.type : null
            }
        });
    } catch (err) {
        if (err.name === 'AbortError') {
            return res.status(504).json({ error: 'Discord did not respond in time. Please try again.' });
        }
        console.error('[WEBHOOK-MANAGER] Info request failed:', err.message);
        res.status(502).json({ error: 'Could not reach Discord. Please try again.' });
    }
});

// --- Send a message ---
router.post('/send', async (req, res) => {
    const webhook = getWebhookFromBody(req);
    if (!webhook) {
        return res.status(400).json({ error: 'Invalid webhook URL. Paste the full URL from Discord.' });
    }

    const body = req.body || {};
    const content = typeof body.content === 'string' ? body.content : '';
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const avatarUrl = typeof body.avatar_url === 'string' ? body.avatar_url.trim() : '';
    const tts = body.tts === true;
    let embeds = body.embeds;

    if (content.length > MAX_CONTENT_LENGTH) {
        return res.status(400).json({ error: 'Message content is limited to 2000 characters.' });
    }

    if (username.length > MAX_USERNAME_LENGTH) {
        return res.status(400).json({ error: 'The display name is limited to 80 characters.' });
    }

    if (avatarUrl && !isValidHttpUrl(avatarUrl)) {
        return res.status(400).json({ error: 'The avatar URL must be a valid http(s) URL.' });
    }

    if (embeds != null) {
        if (!Array.isArray(embeds) || embeds.length === 0 || embeds.length > MAX_EMBEDS) {
            return res.status(400).json({ error: 'Embeds must be a JSON array with 1 to 10 embed objects.' });
        }
        if (embeds.some(e => !e || typeof e !== 'object' || Array.isArray(e))) {
            return res.status(400).json({ error: 'Each embed must be a JSON object.' });
        }
        let embedSize = 0;
        try {
            embedSize = JSON.stringify(embeds).length;
        } catch (e) {
            return res.status(400).json({ error: 'Embeds could not be parsed.' });
        }
        if (embedSize > MAX_EMBED_JSON_LENGTH) {
            return res.status(400).json({ error: 'Embed JSON is too large (max 6000 characters).' });
        }
    }

    const hasContent = content.trim().length > 0;
    const hasEmbeds = Array.isArray(embeds) && embeds.length > 0;
    if (!hasContent && !hasEmbeds) {
        return res.status(400).json({ error: 'Enter a message or an embed before sending.' });
    }

    const payload = { content };
    if (username) payload.username = username;
    if (avatarUrl) payload.avatar_url = avatarUrl;
    if (hasEmbeds) payload.embeds = embeds;
    if (tts) payload.tts = true;

    try {
        const { response, data } = await discordRequest(webhook, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        }, true);

        if (!response.ok) {
            const retryAfter = data && typeof data.retry_after === 'number'
                ? Math.max(1, Math.ceil(data.retry_after))
                : null;
            return res.status(response.status).json({
                error: discordError(response.status, data),
                retryAfterSeconds: retryAfter
            });
        }

        res.json({
            ok: true,
            message: {
                id: data && data.id ? data.id : null,
                channel_id: data && data.channel_id ? data.channel_id : null
            }
        });
    } catch (err) {
        if (err.name === 'AbortError') {
            return res.status(504).json({ error: 'Discord did not respond in time. Please try again.' });
        }
        console.error('[WEBHOOK-MANAGER] Send request failed:', err.message);
        res.status(502).json({ error: 'Could not reach Discord. Please try again.' });
    }
});

// --- Delete a webhook ---
router.post('/delete', async (req, res) => {
    const webhook = getWebhookFromBody(req);
    if (!webhook) {
        return res.status(400).json({ error: 'Invalid webhook URL. Paste the full URL from Discord.' });
    }

    try {
        const { response, data } = await discordRequest(webhook, { method: 'DELETE' });

        if (response.ok) {
            return res.json({ ok: true });
        }

        if (response.status === 404) {
            return res.json({ ok: true, alreadyDeleted: true });
        }

        res.status(response.status).json({ error: discordError(response.status, data) });
    } catch (err) {
        if (err.name === 'AbortError') {
            return res.status(504).json({ error: 'Discord did not respond in time. Please try again.' });
        }
        console.error('[WEBHOOK-MANAGER] Delete request failed:', err.message);
        res.status(502).json({ error: 'Could not reach Discord. Please try again.' });
    }
});

module.exports = router;
