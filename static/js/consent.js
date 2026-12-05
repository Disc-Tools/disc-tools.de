/* Cookie consent: essentials always on, choice persisted in localStorage */
(function () {
    'use strict';

    var KEY = 'dt-consent-v2';
    var ANALYTICS_SRC = 'https://umami.disc-tools.de/script.js';
    var ANALYTICS_ID = '0cf82497-80c8-42a2-b6e4-8a8ae179d1fe';

    function getConsent() {
        try {
            var c = JSON.parse(localStorage.getItem(KEY));
            if (c && typeof c.essential === 'boolean') {
                if (typeof c.marketing !== 'boolean') c.marketing = false;
                if (typeof c.analytics !== 'boolean') c.analytics = false;
                if (typeof c.preferences !== 'boolean') c.preferences = false;
                return c;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    function loadAnalytics() {
        if (document.querySelector('script[data-website-id="' + ANALYTICS_ID + '"]')) return;
        var s = document.createElement('script');
        s.defer = true;
        s.src = ANALYTICS_SRC;
        s.setAttribute('data-website-id', ANALYTICS_ID);
        document.head.appendChild(s);
    }

    function applyConsent(c) {
        if (c.analytics) loadAnalytics();
        document.documentElement.dataset.consent = JSON.stringify(c);
        try { window.__dtConsent = c; } catch (e) { /* ignore */ }
        try { window.dispatchEvent(new CustomEvent('dt-consent', { detail: c })); } catch (e) { /* ignore */ }
    }

    var BANNER_HTML = '<div class="cookie-banner" id="cookieBanner" role="dialog" aria-label="Cookie settings" hidden>' +
        '<div class="cookie-banner-inner">' +
        '<span class="cookie-title">We respect your privacy</span>' +
        '<p class="cookie-text">This site uses essential cookies to keep it working, plus optional cookies for analytics, preferences and advertising. You decide what we may store.</p>' +
        '<div class="cookie-actions">' +
        '<button class="btn btn-ghost btn-sm" data-consent="essential">Only essentials</button>' +
        '<button class="btn btn-primary btn-sm" data-consent="all">Accept all</button>' +
        '<button class="btn btn-ghost btn-sm" id="cookieSelectBtn">Select <i class="fa-solid fa-chevron-down" aria-hidden="true"></i></button>' +
        '</div>' +
        '<div class="cookie-panel" id="cookiePanel" hidden>' +
        '<label class="cookie-row"><span class="cookie-row-text"><strong>Essential</strong><small>Required for login and core functions. Always on.</small></span><span class="switch"><input type="checkbox" checked disabled aria-label="Essential cookies always on"><span class="switch-track" aria-hidden="true"></span></span></label>' +
        '<label class="cookie-row"><span class="cookie-row-text"><strong>Analytics</strong><small>Helps us understand how the tools are used.</small></span><span class="switch"><input type="checkbox" data-cat="analytics" aria-label="Analytics cookies"><span class="switch-track" aria-hidden="true"></span></span></label>' +
        '<label class="cookie-row"><span class="cookie-row-text"><strong>Preferences</strong><small>Remembers your favorites and settings on this device.</small></span><span class="switch"><input type="checkbox" data-cat="preferences" aria-label="Preference cookies"><span class="switch-track" aria-hidden="true"></span></span></label>' +
        '<label class="cookie-row"><span class="cookie-row-text"><strong>Advertising</strong><small>Allows personalized ads via Google AdSense.</small></span><span class="switch"><input type="checkbox" data-cat="marketing" aria-label="Advertising cookies"><span class="switch-track" aria-hidden="true"></span></span></label>' +
        '<button class="btn btn-primary btn-sm" id="cookieSaveBtn">Save selection</button>' +
        '</div></div></div>';

    function ensureBanner() {
        if (document.getElementById('cookieBanner')) return;
        var wrap = document.createElement('div');
        wrap.innerHTML = BANNER_HTML;
        var node = wrap.firstChild;
        if (node) document.body.appendChild(node);
    }

    ensureBanner();

    var banner = document.getElementById('cookieBanner');
    if (!banner) return;

    var panel = document.getElementById('cookiePanel');
    var selectBtn = document.getElementById('cookieSelectBtn');
    var saveBtn = document.getElementById('cookieSaveBtn');

    function save(consent) {
        try { localStorage.setItem(KEY, JSON.stringify(consent)); } catch (e) { /* ignore */ }
        applyConsent(consent);
        banner.hidden = true;
    }

    function setChoices(consent) {
        banner.querySelectorAll('input[data-cat]').forEach(function (box) {
            box.checked = consent[box.dataset.cat] === true;
        });
    }

    function currentSelection() {
        var c = { essential: true, analytics: false, preferences: false, marketing: false };
        banner.querySelectorAll('input[data-cat]').forEach(function (box) {
            c[box.dataset.cat] = box.checked;
        });
        return c;
    }

    var existing = getConsent();
    if (existing) {
        applyConsent(existing);
        banner.hidden = true;
    } else {
        banner.hidden = false;
    }

    banner.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-consent]');
        if (!btn) return;
        if (btn.dataset.consent === 'all') {
            save({ essential: true, analytics: true, preferences: true, marketing: true });
        } else {
            save({ essential: true, analytics: false, preferences: false, marketing: false });
        }
    });

    if (selectBtn) {
        selectBtn.addEventListener('click', function () {
            if (panel) panel.hidden = !panel.hidden;
        });
    }

    if (saveBtn) {
        saveBtn.addEventListener('click', function () {
            save(currentSelection());
        });
    }

    document.addEventListener('click', function (e) {
        var link = e.target.closest('.cookie-settings-link');
        if (!link) return;
        e.preventDefault();
        if (panel) panel.hidden = false;
        banner.hidden = false;
        setChoices(getConsent() || { essential: true, analytics: false, preferences: false, marketing: false });
    });
})();
