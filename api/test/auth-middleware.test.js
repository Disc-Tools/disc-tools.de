const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const express = require('express');
const cookieParser = require('cookie-parser');
const csrfMiddleware = require('../middleware/csrf');
const { COOKIES } = require('../utils/cookies');

const secret = 'testsecret1234567890testsecret';
process.env.JWT_SECRET = secret;

const db = require('../db');
const originalQuery = db.query;
let queryImpl = async () => ({ rows: [] });
db.query = (...args) => queryImpl(...args);

const authMiddleware = require('../middleware/auth');
const { resolveSession, optionalAuth } = authMiddleware;

const originalSetInterval = global.setInterval;
const originalSetTimeout = global.setTimeout;
global.setInterval = () => ({ unref() {} });
global.setTimeout = () => ({ unref() {} });
let partnersRouter;
try {
    partnersRouter = require('../routes/partners');
} finally {
    global.setInterval = originalSetInterval;
    global.setTimeout = originalSetTimeout;
}

const validToken = jwt.sign({ id: '123456789012345678' }, secret, { algorithm: 'HS256' });
const revokedCookies = { [COOKIES.token]: validToken, [COOKIES.sessionId]: '00000000-0000-4000-8000-000000000001' };

function fakeReq(cookies) {
    return { cookies: cookies || {} };
}

function fakeRes() {
    return {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        }
    };
}

describe('resolveSession', () => {
    it('returns the decoded user when the session is active', async () => {
        queryImpl = async () => ({ rows: [{ '?column?': 1 }] });
        const result = await resolveSession(fakeReq(revokedCookies));
        assert.strictEqual(result.user.id, '123456789012345678');
        assert.strictEqual(result.sessionId, revokedCookies[COOKIES.sessionId]);
    });

    it('rejects a revoked or expired session', async () => {
        queryImpl = async () => ({ rows: [] });
        const result = await resolveSession(fakeReq(revokedCookies));
        assert.strictEqual(result.status, 401);
        assert.match(result.error, /Session expired or revoked/);
    });

    it('rejects a token without a session id', async () => {
        const result = await resolveSession(fakeReq({ [COOKIES.token]: validToken }));
        assert.strictEqual(result.status, 401);
    });
});

describe('optionalAuth', () => {
    it('continues without a user for revoked sessions', async () => {
        queryImpl = async () => ({ rows: [] });
        const req = fakeReq(revokedCookies);
        let called = false;
        await optionalAuth(req, fakeRes(), () => { called = true; });
        assert.strictEqual(called, true);
        assert.strictEqual(req.user, undefined);
    });

    it('attaches the user for active sessions', async () => {
        queryImpl = async () => ({ rows: [{ '?column?': 1 }] });
        const req = fakeReq(revokedCookies);
        await optionalAuth(req, fakeRes(), () => {});
        assert.strictEqual(req.user.id, '123456789012345678');
    });
});

describe('protected partner route', () => {
    let server;
    let baseUrl;
    let cookies;

    before(async () => {
        const app = express();
        app.use(express.json());
        app.use(cookieParser());
        app.use(csrfMiddleware);
        app.use(partnersRouter);
        await new Promise((resolve) => {
            server = app.listen(0, '127.0.0.1', () => {
                baseUrl = `http://127.0.0.1:${server.address().port}`;
                resolve();
            });
        });
        cookies = `${COOKIES.token}=${validToken}; ${COOKIES.sessionId}=${revokedCookies[COOKIES.sessionId]}`;
    });

    after(async () => {
        if (server) await new Promise((resolve) => server.close(resolve));
        db.query = originalQuery;
        await db.pool.end();
    });

    it('returns 401 for a revoked session', async () => {
        queryImpl = async () => ({ rows: [] });
        const response = await fetch(`${baseUrl}/api/admin/partner/manage/test-partner`, {
            headers: { Cookie: cookies }
        });
        assert.strictEqual(response.status, 401);
        const body = await response.json();
        assert.match(body.error, /Session expired or revoked/);
    });
});
