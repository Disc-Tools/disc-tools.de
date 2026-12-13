(() => {
    const notice = document.getElementById('cookie-notice');
    const reopen = document.getElementById('show-cookie-notice');
    const dismiss = document.getElementById('dismiss-cookie-notice');
    const storageKey = 'disc-tools-cookie-notice-v1';
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const hiddenFrame = { opacity: 0, transform: 'translateY(16px)' };
    const visibleFrame = { opacity: 1, transform: 'translateY(0)' };
    let animation;
    let openedFromFooter = false;
    let noticeOpen = false;

    function animateNotice(frames, entering) {
        animation?.cancel();
        animation = reducedMotion.matches || typeof notice.animate !== 'function'
            ? undefined
            : notice.animate(frames, {
                duration: entering ? 300 : 240,
                easing: entering ? 'ease-out' : 'ease-in',
                fill: 'both',
            });
        return animation;
    }

    function showNotice(fromFooter) {
        openedFromFooter = fromFooter;
        noticeOpen = true;
        notice.hidden = false;
        reopen?.setAttribute('aria-expanded', 'true');
        animateNotice([hiddenFrame, visibleFrame], true);
        if (fromFooter) dismiss.focus();
    }

    async function hideNotice() {
        noticeOpen = false;
        reopen?.setAttribute('aria-expanded', 'false');
        const exit = animateNotice([visibleFrame, hiddenFrame], false);
        if (exit) {
            try {
                await exit.finished;
            } catch {
                return;
            }
        }
        if (!noticeOpen) notice.hidden = true;
    }

    dismiss.addEventListener('click', async () => {
        try {
            localStorage.setItem(storageKey, 'dismissed');
        } catch {
            // The notice can still be dismissed for this page visit.
        }

        const focusBack = openedFromFooter || notice.contains(document.activeElement);
        await hideNotice();
        if (focusBack) {
            (reopen || document.querySelector('.site-header .brand'))?.focus({ preventScroll: true });
        }
    });

    if (reopen) {
        reopen.setAttribute('aria-expanded', 'false');
        reopen.addEventListener('click', () => {
            // Toggle closed without writing the dismissed choice.
            if (noticeOpen) void hideNotice();
            else showNotice(true);
        });
        reopen.hidden = false;
    }
    try {
        if (localStorage.getItem(storageKey) === 'dismissed') return;
    } catch {
        // Show the notice when browser storage is unavailable.
    }
    showNotice(false);
})();
