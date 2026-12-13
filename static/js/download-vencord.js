(() => {
    const tabs = [...document.querySelectorAll(".dl-tab")];
    const panels = [...document.querySelectorAll(".dl-panel")];
    if (!tabs.length) return;

    const select = (os, focus = false) => {
        tabs.forEach(tab => {
            const active = tab.dataset.os === os;
            tab.setAttribute("aria-selected", String(active));
            tab.tabIndex = active ? 0 : -1;
            if (active && focus) tab.focus();
        });
        panels.forEach(panel => { panel.hidden = panel.dataset.os !== os; });
    };

    tabs.forEach((tab, i) => {
        tab.addEventListener("click", () => select(tab.dataset.os));
        tab.addEventListener("keydown", event => {
            if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
            const dir = event.key === "ArrowRight" ? 1 : -1;
            const next = tabs[(i + dir + tabs.length) % tabs.length];
            select(next.dataset.os, true);
        });
    });

    const ua = navigator.userAgent || "";
    const platform = (navigator.userAgentData?.platform || navigator.platform || "");
    let detected = "linux";
    if (/win/i.test(platform) || /Windows/i.test(ua)) detected = "windows";
    else if (/mac/i.test(platform) || /Macintosh|Mac OS X/i.test(ua)) detected = "macos";
    select(detected);

    document.querySelectorAll(".dl-copy").forEach(button => {
        button.addEventListener("click", async () => {
            const code = button.parentElement.querySelector("code");
            if (!code) return;
            const text = code.textContent.trim();
            try {
                await navigator.clipboard.writeText(text);
            } catch {
                const area = document.createElement("textarea");
                area.value = text;
                area.style.position = "fixed";
                area.style.opacity = "0";
                document.body.appendChild(area);
                area.select();
                document.execCommand("copy");
                area.remove();
            }
            const original = button.textContent;
            button.textContent = "Copied";
            setTimeout(() => { button.textContent = original; }, 1600);
        });
    });
})();
