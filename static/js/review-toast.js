/* Trustpilot review toast: gentle, once, only after a tool worked twice. */
(() => {
    'use strict';

    const REVIEW_URL = 'https://www.trustpilot.com/review/disc-tools.de';
    const COUNT_KEY = 'dt-review-success-count';
    const LAST_KEY = 'dt-review-last-success';
    const SUPPRESS_KEY = 'dt-review-suppressed-until';
    const DAY = 24 * 60 * 60 * 1000;
    const COOLDOWN_MS = 10000; // lookup + copy right after = one success episode
    const SHOW_DELAY_MS = 1200;
    const AUTO_HIDE_MS = 12000;

    // Tool API endpoints whose 2xx response means the tool actually worked.
    // Eligibility/stats/auth/announcements/ads are deliberately absent.
    const TOOL_API = [
        '/api/users/', '/api/user-lookup/', '/api/user-safety/',
        '/api/server-lookup/', '/api/invite-lookup/', '/api/alt-lookup/',
        '/api/avatar-cdn/', '/api/collectibles/', '/api/emoji-stealer/',
        '/api/username-history/', '/api/webhook-manager/', '/api/color-picker/',
        '/api/server-icon/', '/api/username-check/'
    ];
    const EXCLUDED = ['/eligibility', '/stats'];
    // These fire reads on page load; only writes mean the user did something.
    const WRITE_ONLY = ['/api/webhook-manager/', '/api/color-picker/'];

    const store = {
        get(key) { try { return localStorage.getItem(key); } catch { return null; } },
        set(key, value) { try { localStorage.setItem(key, String(value)); } catch { /* private mode */ } },
        remove(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } }
    };

    const suppressed = () => Number(store.get(SUPPRESS_KEY) || 0) > Date.now();
    let interacted = false;
    let toastShown = false;

    const arm = () => { interacted = true; };
    addEventListener('pointerdown', arm, { passive: true });
    addEventListener('keydown', arm);

    function recordSuccess() {
        if (!interacted || toastShown || suppressed()) return;
        const now = Date.now();
        if (now - Number(store.get(LAST_KEY) || 0) < COOLDOWN_MS) return;
        store.set(LAST_KEY, now);
        const count = Number(store.get(COUNT_KEY) || 0) + 1;
        store.set(COUNT_KEY, count);
        if (count >= 2) setTimeout(maybeShow, SHOW_DELAY_MS);
    }

    function bannerVisible() {
        const notice = document.getElementById('cookie-notice');
        if (notice && !notice.hidden && notice.offsetParent !== null) return true;
        // Google Funding Choices message/shield
        return [...document.querySelectorAll('iframe')].some(frame => {
            const src = frame.getAttribute('src') || '';
            return /fundingchoices|googlefc/.test(src) && frame.offsetParent !== null
                && frame.getBoundingClientRect().height > 80;
        });
    }

    function maybeShow(attempt = 0) {
        if (toastShown || suppressed()) return;
        if (bannerVisible()) {
            // Wait for consent UI to clear; if it never does, a later
            // success (count stays >= 2) will try again.
            if (attempt < 90) setTimeout(() => maybeShow(attempt + 1), 1000);
            return;
        }
        show();
    }

    function suppress(days) {
        store.set(SUPPRESS_KEY, Date.now() + days * DAY);
        store.remove(COUNT_KEY);
    }

    function show() {
        toastShown = true;
        suppress(90); // shown once, then quiet for 90 days even if ignored

        const toast = document.createElement('div');
        toast.className = 'review-toast';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');

        const text = document.createElement('p');
        text.textContent = 'Worked? ⭐ Leave a quick Trustpilot review — it helps a lot.';
        const link = document.createElement('a');
        link.href = REVIEW_URL;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Review on Trustpilot';
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'review-toast-close';
        close.setAttribute('aria-label', 'Dismiss review request');
        close.textContent = '×';

        const actions = document.createElement('div');
        actions.className = 'review-toast-actions';
        actions.append(link);
        toast.append(close, text, actions);
        document.body.append(toast);
        requestAnimationFrame(() => toast.classList.add('review-toast-in'));

        let timer;
        const hide = () => {
            clearTimeout(timer);
            toast.classList.remove('review-toast-in');
            setTimeout(() => toast.remove(), 400);
        };
        const armTimer = () => { timer = setTimeout(hide, AUTO_HIDE_MS); };
        armTimer();
        toast.addEventListener('mouseenter', () => clearTimeout(timer));
        toast.addEventListener('mouseleave', armTimer);
        toast.addEventListener('focusin', () => clearTimeout(timer));
        toast.addEventListener('focusout', armTimer);
        close.addEventListener('click', () => { suppress(90); hide(); });
        link.addEventListener('click', () => { suppress(365); hide(); });
    }

    // --- Success signal 1: successful tool API calls ---
    const nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
        window.fetch = function (...args) {
            const result = nativeFetch.apply(this, args);
            try {
                const input = args[0];
                const rawUrl = typeof input === 'string' ? input : input?.url || '';
                const method = (args[1]?.method || input?.method || 'GET').toUpperCase();
                const path = new URL(rawUrl, location.href).pathname;
                const isTool = TOOL_API.some(prefix => path.startsWith(prefix))
                    && !EXCLUDED.some(part => path.includes(part))
                    && (!WRITE_ONLY.some(prefix => path.startsWith(prefix)) || method !== 'GET');
                if (isTool) {
                    result.then(response => { if (response.ok) recordSuccess(); }).catch(() => {});
                }
            } catch { /* never break the tool's own fetch */ }
            return result;
        };
    }

    // --- Success signal 2: copying a result (client-side tools) ---
    if (navigator.clipboard?.writeText) {
        const nativeWrite = navigator.clipboard.writeText.bind(navigator.clipboard);
        navigator.clipboard.writeText = text => nativeWrite(text).then(value => {
            recordSuccess();
            return value;
        });
    }
    const nativeExec = document.execCommand?.bind(document);
    if (nativeExec) {
        document.execCommand = (command, ...rest) => {
            const ok = nativeExec(command, ...rest);
            if (ok && String(command).toLowerCase() === 'copy') recordSuccess();
            return ok;
        };
    }
})();
