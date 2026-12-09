const test = require('node:test');
const assert = require('node:assert/strict');
const { discordFetch } = require('../utils/discord');

test('throws a 429 error when Discord rate-limit retries are exhausted', async () => {
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        status: 429,
        ok: false,
        json: async () => ({ retry_after: 0 })
    });

    try {
        await assert.rejects(
            discordFetch('https://discord.com/api/v10/users/123456789012345678', 'test-token', 'Bot ', 0),
            error => {
                assert.equal(error.response.status, 429);
                return true;
            }
        );
    } finally {
        global.fetch = originalFetch;
    }
});
