/* Disc-Tools: Server Lookup — fetch guild widget by ID and render server card */
(function () {
    'use strict';

    var form = document.getElementById('lookup-form');
    var input = document.getElementById('lookup-input');
    var submitBtn = document.getElementById('lookup-submit');
    var resultEl = document.getElementById('result');

    var STATUS_ICONS = {
        online: 'fa-solid fa-circle status-online',
        idle: 'fa-solid fa-circle status-idle',
        dnd: 'fa-solid fa-circle status-dnd',
        offline: 'fa-solid fa-circle status-offline',
        streaming: 'fa-solid fa-tower-broadcast status-streaming'
    };

    var VERIFICATION_LEVELS = {
        0: 'None',
        1: 'Low',
        2: 'Medium',
        3: 'High',
        4: 'Very High'
    };

    var TIER_NAMES = { 1: 'Tier 1', 2: 'Tier 2', 3: 'Tier 3' };

    /* ---------- Helpers ---------- */
    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;')
            .replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function fmtCount(n) {
        n = Number(n) || 0;
        if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
        if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
        return String(n);
    }

    /* ---------- Render helpers ---------- */
    function loadingHTML(msg) {
        return '<div class="lookup-loading"><i class="fa-solid fa-spinner fa-spin fa-2x"></i><br>' + esc(msg) + '</div>';
    }

    function errorHTML(msg) {
        return '<div class="lookup-error"><i class="fa-solid fa-circle-exclamation"></i><p>' + esc(msg) + '</p></div>';
    }

    function premiumUpsellHTML(headline, sub) {
        return '<div class="premium-upsell">' +
            '<i class="fa-solid fa-crown premium-upsell-icon" aria-hidden="true"></i>' +
            '<h2>' + headline + '</h2><p>' + sub + '</p>' +
            '<ul>' +
            '<li><i class="fa-solid fa-check" aria-hidden="true"></i>Unlimited Username Checker, Account Checker, User, Server and Invite lookups</li>' +
            '<li><i class="fa-solid fa-check" aria-hidden="true"></i>Alt Account Lookup and Username History included</li>' +
            '<li><i class="fa-solid fa-check" aria-hidden="true"></i>Ad-free, HD quote GIFs without a watermark, up to 3 server backups per server across 10 servers</li>' +
            '</ul>' +
            '<p><span class="premium-upsell-price">\u20ac4.99/month</span>, or \u20ac4.99 for a single month with no renewal. Pay with PayPal or card.</p>' +
            '<div class="premium-upsell-actions">' +
            '<a class="button button-primary" href="https://dash.disc-tools.de/premium"><i class="fa-solid fa-crown" aria-hidden="true"></i>Get Premium</a>' +
            '<button type="button" class="button button-outline premium-upsell-dismiss" data-premium-dismiss>Not now</button>' +
            '</div></div>';
    }
    document.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('[data-premium-dismiss]') : null;
        if (!btn) return;
        var card = btn.closest('.premium-upsell');
        if (card) card.outerHTML = '<p class="premium-upsell-compact">Premium unlocks this for \u20ac4.99/month (PayPal or card) \u2014 <a href="https://dash.disc-tools.de/premium">see Premium</a>.</p>';
    });

    var remainingEl = document.createElement('p');
    remainingEl.className = 'premium-remaining';
    remainingEl.hidden = true;
    if (form && form.parentNode) form.parentNode.insertBefore(remainingEl, form.nextSibling);
    function showRemaining(data) {
        if (!data || !data.isLoggedIn || data.isPremium || typeof data.remaining !== 'number') { remainingEl.hidden = true; return; }
        var maxFree = data.maxFree || 3;
        if (data.remaining <= 0) {
            remainingEl.hidden = true;
            if (!resultEl.innerHTML) resultEl.innerHTML = premiumUpsellHTML('You\'ve used your 3 free Server lookups', 'Free accounts get 3 Server Lookup checks in total. Premium removes the limit.');
            return;
        }
        remainingEl.hidden = false;
        remainingEl.innerHTML = data.remaining === 1
            ? 'This is your last free lookup (1 of ' + maxFree + ' left). <a href="https://dash.disc-tools.de/premium">Premium</a> is unlimited.'
            : data.remaining + ' of ' + maxFree + ' free lookups left. <a href="https://dash.disc-tools.de/premium">Premium</a> is unlimited.';
    }
    fetch('/api/server-lookup/eligibility', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(showRemaining).catch(function () {});

    function infoItem(safeLabel, safeValue, sub) {
        return '<div class="result-info-item">' +
            '<span class="result-info-label">' + safeLabel + '</span>' +
            '<span class="result-info-value">' + safeValue + '</span>' +
            (sub != null ? '<span class="result-info-sub">' + sub + '</span>' : '') +
        '</div>';
    }

    function fmtInviteExpiry(iso) {
        if (!iso) return null;
        var d = new Date(iso);
        if (isNaN(d.getTime())) return null;
        var diff = d.getTime() - Date.now();
        if (diff <= 0) return 'Expired';
        var hours = Math.floor(diff / 3600000);
        var days = Math.floor(hours / 24);
        if (days > 0) return 'Expires in ' + days + ' day' + (days === 1 ? '' : 's');
        if (hours > 0) return 'Expires in ' + hours + ' hour' + (hours === 1 ? '' : 's');
        return 'Expires soon';
    }

    function copyRow(label, value) {
        return '<div class="result-copy-row" data-value="' + esc(value) + '">' +
            '<span class="result-copy-label">' + esc(label) + '</span>' +
            '<span class="result-copy-value">' + esc(value) + '</span>' +
            '<button type="button" class="btn-copy" aria-label="Copy ' + esc(label) + '"><i class="fa-solid fa-copy"></i></button>' +
        '</div>';
    }

    function memberStatusIcon(status) {
        return STATUS_ICONS[status] || STATUS_ICONS.offline;
    }

    function activityText(member) {
        var a = member.activity;
        if (!a) return '';
        if (a.type === 4) return a.state || '';
        var parts = [];
        if (a.name) parts.push(a.name);
        if (a.details) parts.push(a.details);
        if (a.state) parts.push(a.state);
        return parts.join(' · ');
    }

    function avatarFor(member) {
        if (safeUrl(member.avatar_url)) return member.avatar_url;
        return 'https://cdn.discordapp.com/embed/avatars/0.png';
    }

    function channelHTML(channels) {
        if (!channels || !channels.length) {
            return '<div class="server-list-empty">No public channels to display.</div>';
        }
        var items = channels
            .slice()
            .sort(function (a, b) { return (a.position || 0) - (b.position || 0); })
            .map(function (c) {
                return '<li class="server-channel">' +
                    '<i class="fa-solid fa-hashtag" aria-hidden="true"></i>' +
                    '<span class="server-channel-name">' + esc(c.name) + '</span>' +
                    '<span class="server-channel-id">' + esc(c.id) + '</span>' +
                '</li>';
            })
            .join('');
        return '<ul class="server-channel-list">' + items + '</ul>';
    }

    function membersHTML(members) {
        if (!members || !members.length) {
            return '<div class="server-list-empty">No members sharing presence to display.</div>';
        }
        var items = members.map(function (m) {
            var act = activityText(m);
            return '<li class="server-member">' +
                '<span class="server-member-avatar">' +
                    '<img src="' + esc(avatarFor(m)) + '" alt="" loading="lazy">' +
                    '<i class="' + memberStatusIcon(m.status) + '" aria-hidden="true"></i>' +
                '</span>' +
                '<span class="server-member-meta">' +
                    '<span class="server-member-name">' + esc(m.username) + '</span>' +
                    (act ? '<span class="server-member-activity">' + esc(act) + '</span>' : '') +
                '</span>' +
            '</li>';
        }).join('');
        return '<ul class="server-member-list">' + items + '</ul>';
    }



/* Only http(s) URLs from API responses may reach href/src (blocks file:, javascript:, data:). */
    function safeUrl(u) { return /^https?:\/\//i.test(u || '') ? u : null; }

    /* ---------- Render result ---------- */
    function renderResult(g) {
        var infoItems = '';
        infoItems += infoItem(
            '<i class="fa-solid fa-hashtag"></i> Server ID',
            '<span class="result-info-mono">' + esc(g.id) + '</span>',
            null
        );
        if (g.member_count != null) {
            infoItems += infoItem(
                '<i class="fa-solid fa-users"></i> Member count',
                '<span class="result-info-mono">' + esc(fmtCount(g.member_count)) + '</span>',
                null
            );
        }
        infoItems += infoItem(
            '<i class="fa-solid fa-user-check"></i> Presence',
            '<span class="result-info-mono">' + esc(fmtCount(g.presence_count)) + '</span>',
            'Members sharing presence'
        );
        if (g.boost_count != null) {
            infoItems += infoItem(
                '<i class="fa-solid fa-gem"></i> Server boosts',
                '<span class="result-info-mono">' + esc(fmtCount(g.boost_count)) + '</span>',
                g.premium_tier ? 'Boost level: ' + esc(TIER_NAMES[g.premium_tier] || ('Tier ' + g.premium_tier)) : null
            );
        }
        if (g.verification_level != null) {
            infoItems += infoItem(
                '<i class="fa-solid fa-shield-halved"></i> Verification',
                '<span class="result-info-mono">' + esc(VERIFICATION_LEVELS[g.verification_level] || g.verification_level) + '</span>',
                null
            );
        }
        infoItems += infoItem(
            '<i class="fa-solid fa-hashtag"></i> Public channels',
            '<span class="result-info-mono">' + esc(g.channels.length) + '</span>',
            null
        );
        infoItems += infoItem(
            '<i class="fa-solid fa-user-group"></i> Visible members',
            '<span class="result-info-mono">' + esc(g.members.length) + '</span>',
            null
        );
        if (g.features && g.features.length) {
            infoItems += infoItem(
                '<i class="fa-solid fa-star"></i> Features',
                '<span class="result-info-mono">' + esc(g.features.length) + '</span>',
                esc(g.features.slice(0, 6).join(' · '))
            );
        }

        var copyRows = '';
        copyRows += copyRow('Server ID', g.id || '');
        if (g.instant_invite) copyRows += copyRow('Invite URL', g.instant_invite);
        copyRows += copyRow('Widget JSON', g.widget_url || '');

        var bannerBg = safeUrl(g.banner_url);
        var iconHTML = safeUrl(g.icon_url)
            ? '<img class="result-avatar" src="' + esc(safeUrl(g.icon_url)) + '" alt="' + esc(g.name) + '">'
            : '<div class="result-avatar result-avatar-fallback"><i class="fa-solid fa-server" aria-hidden="true"></i></div>';

        var invite = /^https:\/\/(?:discord\.gg\/|(?:www\.)?discord(?:app)?\.com\/invite\/)[a-z0-9-]+\/?$/i.test(g.instant_invite) ? g.instant_invite : null;
        var inviteExpiry = fmtInviteExpiry(g.invite_expires_at);

        resultEl.innerHTML =
            '<div class="result-card">' +
                '<section class="result-identity" aria-labelledby="server-result-name">' +
                '<div class="result-banner">' + (bannerBg ? '<img src="' + esc(bannerBg) + '" alt="">' : '') + '</div>' +
                '<div class="result-body">' +
                    '<div class="result-head">' +
                        '<div class="result-avatar-wrap server-icon">' + iconHTML + '</div>' +
                        '<div class="result-name-block">' +
                            '<h2 class="result-display" id="server-result-name">' + esc(g.name) + '</h2>' +
                            '<p class="result-username">' + esc(g.id) + '</p>' +
                        '</div>' +
                    '</div>' +

                    (g.description
                        ? '<p class="server-description">' + esc(g.description) + '</p>'
                        : '') +

                '</div></section>' +
                '<section class="result-details" aria-labelledby="server-details-title">' +
                    '<h2 id="server-details-title">Server information</h2>' +
                    '<div class="result-info-grid">' + infoItems + '</div>' +

                    (invite
                        ? '<div class="server-invite">' +
                            '<div class="server-invite-main">' +
                                '<i class="fa-brands fa-discord" aria-hidden="true"></i>' +
                                '<div>' +
                                    '<span class="server-invite-label">Instant invite</span>' +
                                    '<span class="server-invite-code">' + esc(g.instant_invite.replace(/^https?:\/\/(www\.)?discord(app)?\.com\/invite\//i, '')) + '</span>' +
                                    (inviteExpiry ? '<span class="server-invite-expiry">' + esc(inviteExpiry) + '</span>' : '') +
                                '</div>' +
                            '</div>' +
                            '<a class="button button-primary" href="' + esc(invite) + '" target="_blank" rel="noopener">Join <i class="fa-solid fa-arrow-right"></i></a>' +
                        '</div>'
                        : '<div class="server-invite server-invite-none">' +
                            '<i class="fa-solid fa-ban" aria-hidden="true"></i> No instant invite available for this server.' +
                        '</div>') +

                    '<div class="server-section">' +
                        '<h3 class="result-links-title"><i class="fa-solid fa-hashtag"></i> Public channels</h3>' +
                        channelHTML(g.channels) +
                    '</div>' +

                    '<div class="server-section">' +
                        '<h3 class="result-links-title"><i class="fa-solid fa-user-group"></i> Members sharing presence</h3>' +
                        membersHTML(g.members) +
                    '</div>' +

                    '<div class="result-links">' +
                        '<h3 class="result-links-title">Quick links &amp; copy</h3>' +
                        '<div class="result-copy-list">' +
                            copyRows +
                            '<a class="result-external-link" href="https://discord.com/servers/' + esc(g.id) + '" target="_blank" rel="noopener"><i class="fa-brands fa-discord"></i> View server on Discord</a>' +
                        '</div>' +
                    '</div>' +
                '</section>' +
            '</div>';

        /* Bind copy buttons */
        Array.prototype.forEach.call(resultEl.querySelectorAll('.result-copy-row'), function (row) {
            var btn = row.querySelector('.btn-copy');
            if (!btn) return;
            btn.addEventListener('click', function () {
                var val = row.getAttribute('data-value');
                navigator.clipboard && navigator.clipboard.writeText(val).then(function () {
                    btn.innerHTML = '<i class="fa-solid fa-check"></i>';
                    setTimeout(function () { btn.innerHTML = '<i class="fa-solid fa-copy"></i>'; }, 1500);
                }).catch(function () {});
            });
        });

        /* Reveal animation */
        var card = resultEl.querySelector('.result-card');
        if (card) card.classList.add('result-card-in');
        resultEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    /* ---------- Lookup logic ---------- */
    var login = document.querySelector('.lookup-login');

    function lookup(id, attempt) {
        if (submitBtn.disabled) return;
        if (!/^\d{17,20}$/.test(id)) {
            resultEl.innerHTML = errorHTML('That doesn\'t look like a valid Discord server ID. IDs are 17-20 digits long.');
            return;
        }

        history.replaceState(null, '', '/tools/server-lookup/?serverid=' + id);
        submitBtn.disabled = true;
        login.hidden = true;
        resultEl.innerHTML = loadingHTML('Looking up...');

        fetch('/api/server-lookup/' + encodeURIComponent(id), { cache: 'no-store' })
            .then(function (r) {
                var ct = r.headers.get('content-type') || '';
                if (ct.indexOf('application/json') === -1) {
                    throw new Error('Unexpected server response (please try again).');
                }
                return r.json().then(function (body) { return { ok: r.ok, status: r.status, body: body }; });
            })
            .then(function (res) {
                if (res.status === 429 && !attempt) {
                    resultEl.innerHTML = loadingHTML('Rate limited, retrying in a few seconds...');
                    setTimeout(function () { lookup(id, 1); }, 2600);
                    throw '__retry__';
                }
                if (!res.ok || !res.body || res.body.error) {
                    var msg = res.body && res.body.error;
                    if (res.status === 401) {
                        login.hidden = false;
                        msg = 'Log in with Discord to use Server Lookup.';
                    }
                    else if (res.status === 403 && msg === 'Free limit reached') { remainingEl.hidden = true; resultEl.innerHTML = premiumUpsellHTML('You\'ve used your 3 free Server lookups', 'Free accounts get 3 Server Lookup checks in total. Premium removes the limit.'); throw '__limit__'; }
                    else if (res.status === 429) msg = 'Too many requests \u2014 wait a few seconds and try again.';
                    else if (res.status === 404) msg = 'Server not found or its widget is disabled.';
                    else if (!msg || /500|failed/i.test(msg)) msg = 'Failed to fetch server.';
                    throw msg;
                }
                renderResult(res.body);
            })
            .catch(function (err) {
                if (err !== '__retry__' && err !== '__limit__') resultEl.innerHTML = errorHTML(err || 'Failed to fetch server.');
            }).finally(function () { submitBtn.disabled = false; });
    }

    /* ---------- Events ---------- */
    form.addEventListener('submit', function (e) {
        e.preventDefault();
        var id = (input.value || '').trim();
        if (!id) return;
        lookup(id);
    });

    Array.prototype.forEach.call(document.querySelectorAll('.hint-example'), function (el) {
        el.addEventListener('click', function () {
            input.value = el.getAttribute('data-id');
            form.requestSubmit();
        });
    });

    /* Prefill from URL (?serverid=) */
    var params = new URLSearchParams(location.search);
    var prefilled = params.get('serverid') || params.get('id');
    if (prefilled && /^\d{17,20}$/.test(prefilled)) {
        input.value = prefilled;
        lookup(prefilled);
    }

})();
