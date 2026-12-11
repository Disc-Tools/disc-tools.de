const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const fromAPI = createRequire(require('node:path').resolve(__dirname, '../index.js'));
const express = fromAPI('express');

test('serves the existing single and batch contracts over HTTP', async () => {
    const blockedTokens = new Set();
    let recordedViolations = 0;
    const loggedRateLimits = [];
    const scope = { module: {}, URL, performance, process: { env: {} },
        require(name) {
            if (name === './link-cleaner') return require('../routes/link-cleaner');
            if (name === '../middleware/rateLimiter') return require('../middleware/rateLimiter');
            if (name === '../middleware/auth') return { resolveSession: async () => ({}) };
            if (name === '../db') {
                return { query: async (sql, params) => {
                    if (sql.includes('WITH used')) return { rowCount: 1 };
                    if (sql.includes('SELECT $1, user_id, id, name, 429, $2')) {
                        loggedRateLimits.push(params);
                        return { rowCount: 1 };
                    }
                    return { rows: [{ user_id: 'test-user', token_id: params[0], premium: true }] };
                } };
            }
            if (name === '../utils/clientIp') return require('../utils/clientIp');
            if (name === '../utils/developerSessions') return () => ({});
            if (name === '../utils/developerRestrictions') return () => ({
                activeBlock: async (userId, tokenId) => blockedTokens.has(tokenId) ? 55 : null,
                recordViolation: async (userId, tokenId) => {
                    blockedTokens.add(tokenId);
                    recordedViolations++;
                    return 60;
                }
            });
            if (name.startsWith('../utils/')) return {};
            return fromAPI(name);
        } };
    runInNewContext(readFileSync(require('node:path').join(__dirname, '../routes/auth.js'), 'utf8'), scope);
    const app = express();
    app.use(express.json({ limit: '10kb' }));
    app.use(scope.module.exports);
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening');
        const http = require('node:http');
        const send = (path, body, key = true) => new Promise((resolve, reject) => {
            const req = http.request({
                host: '127.0.0.1', port: server.address().port, path, method: 'POST',
                headers: {
                    Host: 'developers.disc-tools.de', 'Content-Type': 'application/json',
                    ...(key ? { Authorization: 'Bearer dt_' + (typeof key === 'string' ? key : 'a').repeat(43) } : {})
                }
            }, res => {
                let data = '';
                res.on('data', chunk => { data += chunk; });
                res.on('end', () => resolve([res.statusCode, JSON.parse(data), res.headers]));
            });
            req.on('error', reject);
            req.end(JSON.stringify(body));
        });
        const [status, result, headers] = await send('/developer-link-cleaner', { url: 'https://example.com/?utm_source=x&fbclid=y&id=123' });
        assert.equal(status, 200);
        assert.equal(result.url, 'https://example.com/?id=123');
        assert.deepEqual(result.removed, ['utm_source', 'fbclid']);
        assert.match(result.request_id, /^[0-9a-f-]{36}$/);
        assert.equal(headers['x-request-id'], result.request_id);
        assert.equal(result.stats.total, 2);
        const [batchStatus, batch] = await send('/developer-link-cleaner-batch', { urls: ['https://example.com/?twclid=x', 'invalid'] });
        assert.equal(batchStatus, 200);
        assert.equal(batch.results[0].url, 'https://example.com/');
        assert.equal(batch.results[1].status, 400);
        const destination = encodeURIComponent('https://example.net/?gclid=1');
        const url = 'https://example.com/?next=' + destination + '&utm_source=test';
        const [, shallow] = await send('/developer-link-cleaner', { url, recursive: false });
        assert.equal(shallow.url, 'https://example.com/?next=' + destination);
        const [, shallowBatch] = await send('/developer-link-cleaner-batch', { urls: [url], recursive: false });
        assert.equal(shallowBatch.results[0].url, shallow.url);
        const signed = 'https://example.net/?sig=S%2b&token=abc&expires=100&gclid=track';
        const [signedStatus, signedResult] = await send('/developer-link-cleaner', { url: signed });
        assert.equal(signedStatus, 200);
        assert.equal(signedResult.url, signed);
        assert.deepEqual(signedResult.removed, []);
        assert.equal(signedResult.stats.total, 0);
        assert.equal(signedResult.retained[0].reason, 'signed_url');
        assert.deepEqual(signedResult.protected_urls, [{ depth: 0, parameters: ['sig'] }]);
        assert.match(signedResult.request_id, /^[0-9a-f-]{36}$/);
        const [, signedBatch] = await send('/developer-link-cleaner-batch', { urls: [signed, 'https://example.net/?gclid=x'] });
        assert.deepEqual(signedBatch.results[0].retained, signedResult.retained);
        assert.deepEqual(signedBatch.results[1].removed, ['gclid']);
        assert.equal('retained' in signedBatch.results[1], false);
        for (const [input, final, removed] of [
            ['https://example.net/', 'https://example.net/', []],
            ['https://example.net/?token=abc&expires=100&gclid=x&gclid=y', 'https://example.net/?token=abc&expires=100', ['gclid']],
            ['https://example.net/?signature=x&sig=y&token=abc&expires=100&utm_source=z', 'https://example.net/?signature=x&sig=y&token=abc&expires=100&utm_source=z', []]
        ]) {
            const [code, response] = await send('/developer-link-cleaner', { url: input });
            assert.equal(code, 200);
            assert.equal(typeof response.url, 'string');
            assert.equal(response.url, final);
            assert.deepEqual(response.removed, removed);
            assert.equal(response.stats.total, removed.length);
            assert.equal(Object.values(response.stats.categories).reduce((sum, count) => sum + count, 0), removed.length);
            assert.equal(response.stats.occurrences, removed.length ? 2 : 0);
            assert.ok(Array.isArray(response.candidates));
            assert.ok(Array.isArray(response.candidate_details));
            assert.match(response.request_id, /^[0-9a-f-]{36}$/);
        }
        assert.equal(signedBatch.results[0].url, signed);
        assert.equal(signedBatch.results[1].url, 'https://example.net/');
        for (const body of [{ url: 'invalid' }, { url: null }, {}]) {
            const [code, response] = await send('/developer-link-cleaner', body, 'd');
            assert.equal(code, 400);
            assert.match(response.error, /absolute HTTP or HTTPS URL/);
        }
        assert.equal((await send('/developer-link-cleaner', { url: 'https://example.com' }, false))[0], 401);
        const rateBody = { url: 'https://example.com/' };
        for (let i = 0; i < 11; i++) {
            assert.equal((await send('/developer-link-cleaner', rateBody, 'b'))[0], 200);
        }
        const [limited, limitBody, limitHeaders] =
            await send('/developer-link-cleaner-batch', { urls: [rateBody.url] }, 'b');
        assert.equal(limited, 429);
        assert.equal(limitBody.retryAfterSeconds, 60);
        assert.equal(limitHeaders['retry-after'], '60');
        const [blocked, , blockedHeaders] = await send('/developer-link-cleaner', rateBody, 'b');
        assert.equal(blocked, 429);
        assert.equal(blockedHeaders['retry-after'], '55');
        assert.equal(recordedViolations, 1);
        assert.equal(loggedRateLimits.length, 2);
        assert.equal(loggedRateLimits[0][0], limitHeaders['x-request-id']);
        assert.equal(loggedRateLimits[1][0], blockedHeaders['x-request-id']);
        assert.notEqual(loggedRateLimits[0][0], loggedRateLimits[1][0]);
        assert.equal(loggedRateLimits[0][2], loggedRateLimits[1][2]);
        assert.equal(loggedRateLimits[0][3], 'test-user');
        assert.equal(loggedRateLimits[1][3], 'test-user');
        assert.equal((await send('/developer-link-cleaner', rateBody, 'c'))[0], 200);
    } finally {
        server.close();
    }
});
