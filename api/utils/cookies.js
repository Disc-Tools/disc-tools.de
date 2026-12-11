const HOST_COOKIE = Object.freeze({
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/'
});

const COOKIES = Object.freeze({
    token: '__Host-token',
    sessionId: '__Host-session-id',
    discordAt: '__Host-discord-at',
    discordRefresh: '__Host-discord-refresh',
    oauthState: '__Host-oauth-state',
    redirectTo: '__Host-redirect-to',
    linkState: '__Host-oauth-link-state',
    linkProvider: '__Host-oauth-link-provider',
    spotifyState: '__Host-spotify-oauth-state'
});

const LEGACY_COOKIES = Object.freeze([
    'token',
    'session_id',
    'discord_at',
    'discord_refresh',
    'oauth_state',
    'redirect_to',
    'oauth_link_state',
    'oauth_link_provider',
    'spotify_oauth_state'
]);

// Only clear legacy cookies the browser actually sent; clearing absent
// cookies bloats response headers (login callback sent ~30 Set-Cookie).
function clearLegacyCookies(res, names = LEGACY_COOKIES, req = null) {
    const present = req && req.cookies ? req.cookies : null;
    for (const name of names) {
        if (present && !(name in present)) continue;
        res.clearCookie(name, HOST_COOKIE);
        res.clearCookie(name, { ...HOST_COOKIE, domain: '.disc-tools.de' });
    }
}

function clearAuthCookies(res, req = null) {
    for (const name of Object.values(COOKIES)) {
        res.clearCookie(name, HOST_COOKIE);
    }
    clearLegacyCookies(res, LEGACY_COOKIES, req);
}

module.exports = { HOST_COOKIE, COOKIES, LEGACY_COOKIES, clearLegacyCookies, clearAuthCookies };
