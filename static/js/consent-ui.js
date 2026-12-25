(() => {
    const notice = document.getElementById('cookie-notice');
    const settings = document.getElementById('show-cookie-notice');
    const select = document.getElementById('select-ad-consent');
    const options = document.getElementById('ad-consent-options');
    const advertising = document.getElementById('allow-advertising');
    const analytics = document.getElementById('allow-analytics');
    const slots = [...document.querySelectorAll('.ad-slot')];
    const storageKey = 'disc-tools-consent-v3';
    const live = location.hostname === 'disc-tools.de';
    const privatePage = /^\/(?:profile|verify|success|blocked)(?:\/|$)/.test(location.pathname);
    let choice;
    let eligibility;
    let adsPushed = false;
    let adsInitStarted = false;
    let analyticsStarted = false;
    // 'google' once Google's Privacy & messaging CMP is detected on the page:
    // Google then gates ad serving on its own consent message, so our banner
    // must not double-gate advertising. Until Antonio publishes that message
    // in AdSense (no CMP present), we fall back to our own advertising toggle
    // exactly as before, so nothing regresses in the meantime.
    let adsMode = 'pending';
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let noticeOpen = false;
    let noticeDismissed = false;
    let noticeAnimation;

    function animateNotice(entering) {
        noticeAnimation?.cancel();
        if (reducedMotion.matches || typeof notice.animate !== 'function') {
            noticeAnimation = undefined;
            return undefined;
        }
        const hiddenFrame = { opacity: 0, transform: 'translateY(16px)' };
        const visibleFrame = { opacity: 1, transform: 'translateY(0)' };
        noticeAnimation = notice.animate(
            entering ? [hiddenFrame, visibleFrame] : [visibleFrame, hiddenFrame],
            { duration: entering ? 300 : 240, easing: entering ? 'ease-out' : 'ease-in', fill: 'both' },
        );
        return noticeAnimation;
    }

    function showNotice() {
        noticeOpen = true;
        notice.hidden = false;
        settings?.setAttribute('aria-expanded', 'true');
        animateNotice(true);
    }

    function hideNotice() {
        noticeOpen = false;
        noticeDismissed = true;
        settings?.setAttribute('aria-expanded', 'false');
        const exit = animateNotice(false);
        if (!exit) {
            notice.hidden = true;
            return;
        }
        exit.finished.then(() => {
            if (!noticeOpen) notice.hidden = true;
        }).catch(() => {});
    }

    try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        const previous = JSON.parse(localStorage.getItem('dt-consent-v2'));
        if (typeof saved?.analytics === 'boolean' && typeof saved.advertising === 'boolean') {
            choice = saved;
        } else if (previous?.essential === true) {
            choice = { analytics: previous.analytics === true, advertising: previous.marketing === true };
        }
    } catch {
        // Consent can still be set for this page visit.
    }

    function startAnalytics() {
        if (!live || privatePage || !choice?.analytics || analyticsStarted) return;
        analyticsStarted = true;
        const tracker = document.createElement('script');
        tracker.src = 'https://umami.disc-tools.de/script.js';
        tracker.async = true;
        tracker.dataset.websiteId = '0cf82497-80c8-42a2-b6e4-8a8ae179d1fe';
        tracker.dataset.domains = 'disc-tools.de';
        tracker.dataset.excludeSearch = 'true';
        tracker.dataset.excludeHash = 'true';
        document.head.append(tracker);
    }

    function pushAds() {
        if (adsPushed) return;
        adsPushed = true;
        for (const slot of slots) {
            slot.hidden = false;
            try {
                (window.adsbygoogle = window.adsbygoogle || []).push({});
            } catch {
                slot.hidden = true;
            }
        }
    }

    function googleCmpPresent() {
        return typeof window.__tcfapi === 'function'
            || !!window.googlefc
            || !!document.querySelector('iframe[name="googlefcPresent"]');
    }

    function waitForGoogleCmp(timeoutMs) {
        return new Promise(resolve => {
            const started = Date.now();
            const check = () => {
                if (googleCmpPresent()) resolve(true);
                else if (Date.now() - started >= timeoutMs) resolve(false);
                else setTimeout(check, 100);
            };
            check();
        });
    }

    function useGoogleConsent() {
        adsMode = 'google';
        // Advertising consent is Google's message now; hide our toggle so
        // visitors are not asked twice. Analytics/essentials stay ours.
        const row = advertising?.closest('.ad-consent-option');
        if (row) row.hidden = true;
        const intro = notice?.querySelector('p');
        if (intro) {
            intro.textContent = 'Disc-Tools uses essential storage for site features. You can also allow analytics with Umami. Advertising consent is handled by Google\u2019s message.';
        }
    }

    // Pushing ad units before the visitor answers Google's message burns
    // them: AdSense no-fills pre-consent and never retries that <ins>, so
    // the slot stayed empty until a manual reload (when consent was
    // already stored). Wait for the TCF consent state to settle, then push
    // once -- the same state a reload would push in, without reloading.
    function pushAdsWhenGoogleConsentReady() {
        let settled = false;
        let sawMessage = false;
        const started = Date.now();
        const pushOnce = () => {
            if (settled) return;
            settled = true;
            // Let Google persist the choice and update its internal
            // consent state before requesting ads.
            setTimeout(pushAds, 350);
        };
        const onTcData = (tcData, success) => {
            if (!success || !tcData) return;
            // gdprApplies === false: no message will show, serve normally.
            // 'tcloaded': consent already stored (returning visitor).
            // 'useractioncomplete': visitor just answered the message,
            // consent or not -- AdSense itself decides personalized vs
            // limited/no ads from the TC string; we just request fill.
            // 'cmpuishown': message is up, keep waiting.
            if (tcData.eventStatus === 'cmpuishown') sawMessage = true;
            if (tcData.gdprApplies === false
                || tcData.eventStatus === 'tcloaded'
                || tcData.eventStatus === 'useractioncomplete') {
                pushOnce();
            }
        };
        // Root cause of the no-fill bug: waitForGoogleCmp() can resolve via
        // the googlefcPresent iframe / window.googlefc BEFORE window.__tcfapi
        // exists, so a one-shot addEventListener registration was silently
        // skipped -- and Google's CMP answers getTCData with success=false,
        // so polling that never pushed either. Slots stayed hidden forever.
        // Fix: keep (re-)registering the listener until settled. Registering
        // after the CMP has loaded immediately reports the current status,
        // so a late registration still catches tcloaded/useractioncomplete.
        // A ping poll is a second signal: message visible -> hidden means
        // the visitor answered. (Google's ping callback passes no success
        // flag, so only the data is checked.)
        let hiddenSince = 0;
        const tick = () => {
            if (settled || adsPushed) return;
            if (Date.now() - started > 120000) return;
            try {
                if (typeof window.__tcfapi === 'function') {
                    window.__tcfapi('addEventListener', 2, onTcData);
                    window.__tcfapi('ping', 2, data => {
                        if (!data) return;
                        if (data.gdprApplies === false) pushOnce();
                        else if (data.displayStatus === 'visible') { sawMessage = true; hiddenSince = 0; }
                        else if (sawMessage && data.cmpLoaded && data.displayStatus === 'hidden') pushOnce();
                        else if (data.cmpLoaded && data.displayStatus === 'hidden') {
                            // Returning visitor: consent already stored, the
                            // message never shows, and tcloaded can be missed
                            // if the listener registered too early/late --
                            // slots then stayed hidden forever. If the CMP
                            // is loaded and its message stays hidden for a
                            // sustained grace period (long enough that a
                            // first-visit message would have appeared), the
                            // consent state is settled: push.
                            if (!hiddenSince) hiddenSince = Date.now();
                            else if (Date.now() - hiddenSince >= 5000) pushOnce();
                        }
                    });
                } else if (!googleCmpPresent()) {
                    // CMP vanished (blocked after load): own-banner gate.
                    adsMode = 'own';
                    if (choice?.advertising) pushOnce();
                    return;
                }
            } catch {
                // Keep trying until the deadline.
            }
            if (!settled) setTimeout(tick, 1000);
        };
        tick();
    }

    async function startAds() {
        if (!live || !slots.length || adsInitStarted) return;
        adsInitStarted = true;
        // Retry once: a single slow/failed eligibility check used to mean
        // no ads for the whole page view. Still fail closed (no script)
        // if premium status stays unknown, so Premium never sees ads.
        eligibility ??= (async () => {
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const response = await fetch('/api/alt-lookup/eligibility', {
                        cache: 'no-store',
                        signal: AbortSignal.timeout(8000),
                    });
                    if (response.ok) return (await response.json()).isPremium === false;
                } catch { /* retry once below */ }
            }
            return false;
        })();
        // Premium (or eligibility unknown): no ad script at all, so Premium
        // users never see Google's consent message either.
        if (!await eligibility) {
            adsMode = 'none';
            return;
        }

        const stylesheet = document.createElement('link');
        stylesheet.rel = 'stylesheet';
        stylesheet.href = '/static/css/ads.css?v=20261116-live1';
        const stylesReady = new Promise(resolve => {
            stylesheet.addEventListener('load', resolve, { once: true });
            stylesheet.addEventListener('error', resolve, { once: true });
        });
        document.head.append(stylesheet);

        // Load adsbygoogle early: Google's Privacy & messaging CMP rides on
        // this script and can only show its GDPR message if it is present.
        const scriptLoaded = await new Promise(resolve => {
            const script = document.createElement('script');
            script.async = true;
            script.crossOrigin = 'anonymous';
            script.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-6223306610300371';
            script.addEventListener('load', () => resolve(true), { once: true });
            script.addEventListener('error', () => resolve(false), { once: true });
            document.head.append(script);
        });
        if (!scriptLoaded) {
            adsMode = 'own';
            adsInitStarted = false;
            return;
        }
        await stylesReady;

        if (await waitForGoogleCmp(8000)) {
            useGoogleConsent();
            // Do not push yet: units pushed before the consent choice is
            // made get no-filled and never retry. Push once it settles.
            pushAdsWhenGoogleConsentReady();
        } else {
            // Google message not published (yet) or not applicable to this
            // visitor: keep the previous own-banner gate.
            adsMode = 'own';
            if (choice?.advertising) pushAds();
        }
    }

    function toggleOptions(expanded) {
        options.hidden = !expanded;
        select.setAttribute('aria-expanded', String(expanded));
        if (expanded) {
            advertising.checked = choice?.advertising === true;
            analytics.checked = choice?.analytics === true;
        }
    }

    function saveChoice(value) {
        choice = value;
        try {
            localStorage.setItem(storageKey, JSON.stringify(choice));
        } catch {
            if ((analyticsStarted && !choice.analytics) || (adsPushed && adsMode === 'own' && !choice.advertising)) {
                // The preference could not be persisted, so reloads would restore the old choice.
                document.querySelector('.ad-consent-policy').textContent = 'This browser could not save your choice. Clear site data to remove saved permissions.';
                return;
            }
        }
        hideNotice();
        toggleOptions(false);
        settings?.focus();
        if ((adsPushed && adsMode === 'own' && !choice.advertising) || (analyticsStarted && !choice.analytics)) {
            location.reload();
            return;
        }
        startAnalytics();
        if (adsMode === 'own' && choice.advertising) pushAds();
        else void startAds();
    }

    settings?.setAttribute('aria-expanded', 'false');
    settings?.addEventListener('click', () => {
        if (noticeOpen) {
            // Toggle closed without saving or changing the stored choice.
            hideNotice();
            toggleOptions(false);
            return;
        }
        showNotice();
        toggleOptions(true);
        analytics.focus();
    });
    select.addEventListener('click', () => toggleOptions(options.hidden));
    document.getElementById('save-ad-consent').addEventListener('click', () => saveChoice({
        advertising: adsMode === 'google' ? choice?.advertising === true : advertising.checked === true,
        analytics: analytics.checked === true,
    }));
    notice.addEventListener('click', event => {
        const button = event.target.closest('[data-ad-consent]');
        if (!button) return;
        const enabled = button.dataset.adConsent === 'allow';
        saveChoice({
            analytics: enabled,
            advertising: adsMode === 'google' ? (choice?.advertising ?? enabled) : enabled,
        });
    });

    startAnalytics();
    if (live && slots.length && !choice) {
        // Give Google's message a chance to appear before showing our banner,
        // so EEA visitors do not get two banners at once. Cap the wait so the
        // analytics banner still shows if eligibility/script is slow.
        const showBanner = () => { if (!choice && !noticeOpen && !noticeDismissed) showNotice(); };
        const cap = new Promise(resolve => setTimeout(resolve, 6000));
        void Promise.race([startAds(), cap]).then(showBanner, showBanner);
    } else {
        if (!choice) showNotice();
        void startAds();
    }
})();
