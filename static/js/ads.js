(() => {
    const notice = document.getElementById('cookie-notice');
    const settings = document.getElementById('show-cookie-notice');
    const select = document.getElementById('select-ad-consent');
    const options = document.getElementById('ad-consent-options');
    const advertising = document.getElementById('allow-advertising');
    const save = document.getElementById('save-ad-consent');
    const slots = [...document.querySelectorAll('.ad-slot')];
    const storageKey = 'disc-tools-ad-consent-v1';
    const scriptUrl = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-6223306610300371';
    let choice;
    let eligibility;
    let adsStarted = false;

    try {
        choice = localStorage.getItem(storageKey);
    } catch {
        // Consent can still be set for this page visit.
    }

    async function showAds() {
        if (choice !== 'allow' || adsStarted) return;

        eligibility ??= fetch('/api/alt-lookup/eligibility', {
            cache: 'no-store',
            signal: AbortSignal.timeout(8000),
        }).then(async response => response.ok && (await response.json()).isPremium === false)
            .catch(() => false);

        if (!await eligibility || choice !== 'allow' || adsStarted) return;
        adsStarted = true;

        const stylesheet = document.createElement('link');
        stylesheet.rel = 'stylesheet';
        stylesheet.href = '/static/css/ads.css?v=6';
        const stylesReady = new Promise(resolve => {
            stylesheet.addEventListener('load', resolve, { once: true });
            stylesheet.addEventListener('error', resolve, { once: true });
        });
        document.head.append(stylesheet);

        const script = document.createElement('script');
        script.async = true;
        script.crossOrigin = 'anonymous';
        script.src = scriptUrl;
        script.addEventListener('load', async () => {
            await stylesReady;
            if (choice !== 'allow') return;
            for (const slot of slots) {
                slot.hidden = false;
                try {
                    (window.adsbygoogle = window.adsbygoogle || []).push({});
                } catch {
                    slot.hidden = true;
                }
            }
        }, { once: true });
        document.head.append(script);
    }

    function toggleOptions(expanded) {
        options.hidden = !expanded;
        select.setAttribute('aria-expanded', String(expanded));
        if (expanded) advertising.checked = choice === 'allow';
    }

    function saveChoice(value) {
        choice = value;
        try {
            localStorage.setItem(storageKey, choice);
        } catch {
            // The selection still applies to the current page.
        }
        notice.hidden = true;
        toggleOptions(false);
        settings.focus();
        if (choice === 'deny' && adsStarted) {
            for (const slot of slots) slot.hidden = true;
            window.location.reload();
        } else {
            void showAds();
        }
    }

    settings.addEventListener('click', () => {
        notice.hidden = false;
        toggleOptions(true);
        advertising.focus();
    });
    select.addEventListener('click', () => toggleOptions(options.hidden));
    save.addEventListener('click', () => saveChoice(advertising.checked ? 'allow' : 'deny'));
    notice.addEventListener('click', event => {
        const button = event.target.closest('[data-ad-consent]');
        if (button) saveChoice(button.dataset.adConsent);
    });

    notice.hidden = choice === 'allow' || choice === 'deny';
    void showAds();
})();
