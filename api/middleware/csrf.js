const allowedOrigins = ["https://admin.disc-tools.de", 'https://disc-tools.de', 'https://www.disc-tools.de', 'https://dash.disc-tools.de', 'https://partner.disc-tools.de', 'https://developers.disc-tools.de', 'https://advertising.disc-tools.de', 'https://ads.disc-tools.de', 'https://jobs.disc-tools.de'];
const AUTH_COOKIES = ['__Host-token', '__Host-session-id', 'token', 'session_id'];
function csrfMiddleware(req, res, next) {
    if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) return next();
    const cookies = req.cookies || {};
    const hasAuthCookie = AUTH_COOKIES.some(name => cookies[name]) ||
        Object.keys(cookies).some(name => name.includes('developer') && name.includes('session'));
    const isAdmin = String(req.path).toLowerCase().startsWith('/api/admin');
    // Cookie-authenticated mutations (and all admin mutations) require a
    // same-site Origin. Bearer/API-key and unauthenticated requests are
    // not CSRF-able and pass through.
    if (hasAuthCookie || isAdmin) {
        let origin = req.headers.origin;
        // Some mobile browsers (Opera) omit Origin on same-site POSTs.
        // Fall back to Referer origin, still requiring an allowed site.
        if (!origin && req.headers.referer) {
            try { origin = new URL(req.headers.referer).origin; } catch { origin = undefined; }
        }
        const fetchSite = req.headers['sec-fetch-site'];
        if ((!origin || !allowedOrigins.includes(origin)) && !['same-origin','same-site'].includes(fetchSite) && req.headers['x-disc-tools-client'] !== '1') {
            console.warn(`[CSRF] Blocked ${req.method} ${req.path} without valid Origin: ${origin}`);
            return res.status(403).json({ error: 'CSRF blocked - invalid origin' });
        }
        const cookieToken = cookies['csrf_token'];
        const headerToken = req.headers['x-csrf-token'] || req.headers['x-xsrf-token'];
        if (cookieToken && headerToken && cookieToken !== headerToken) {
            return res.status(403).json({ error: 'CSRF token mismatch' });
        }
    }
    next();
}
module.exports = csrfMiddleware;
