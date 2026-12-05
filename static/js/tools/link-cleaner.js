/* Disc-Tools: Link Cleaner — removes tracking params, TikTok-aware, 100% client-side */
(function () {
    'use strict';
    var input = document.getElementById('lc-input');
    var btnClean = document.getElementById('lc-clean');
    var btnPaste = document.getElementById('lc-paste');
    var btnClear = document.getElementById('lc-clear');
    var fileInput = document.getElementById('lc-file');
    var countEl = document.getElementById('lc-count');
    var resultsEl = document.getElementById('lc-results');
    var outputCard = document.getElementById('lc-output-card');
    var statsEl = document.getElementById('lc-stats');
    var btnCopyAll = document.getElementById('lc-copy-all');
    var btnDownload = document.getElementById('lc-download');

    function getOpts() {
        var opts = {};
        document.querySelectorAll('.lc-opt input[data-opt]').forEach(function (cb) {
            opts[cb.getAttribute('data-opt')] = cb.checked;
        });
        return opts;
    }

    function normalizeUrl(raw) {
        var url = raw.trim();
        var markdown = /^\[[^\]]*\]\((.*)\)$/.exec(url);
        if (markdown) url = markdown[1];
        if (/^https?:\/\//i.test(url)) return url;
        if (/^(?:[^.\s/:]+\.)+[^.\s/:]+(?:[/:?#]|$)/u.test(url)) return 'https://' + url;
        return null;
    }

    function cleanSingleUrl(raw, opts) {
        try {
            var normalized = normalizeUrl(raw);
            var result = DiscToolsLinkCleaner.cleanLink(normalized, opts, { recursive: opts.recursive });
            return { original: raw, cleaned: result.url, removed: result.removed,
                candidates: result.candidate_details, stats: result.stats, error: null };
        } catch {
            return { original: raw, cleaned: raw, removed: [], candidates: [], stats: { total: 0, categories: {}, occurrences: 0 }, error: 'Invalid URL' };
        }
    }

    function extractUrls(text) {
        var urls = [];
        text.split(/[\r\n]+/).forEach(function (line) {
            line = line.trim();
            if (!line) return;
            if (/^\[[^\]]*\]\(.*\)$/.test(line)) {
                urls.push(line);
                return;
            }
            var tokens = line.split(/\s+|[,;|](?=https?:\/\/)/i);
            tokens.filter(normalizeUrl).forEach(function (token) { urls.push(token); });
        });
        return urls;
    }

    function renderResults(list) {
        resultsEl.innerHTML = '';
        var totalRemoved = 0;
        var changedCount = 0;
        list.forEach(function (res, idx) {
            var changed = res.cleaned !== res.original && !res.error;
            if (changed) changedCount++;
            totalRemoved += res.stats.occurrences;
            var wrap = document.createElement('div');
            wrap.className = 'lc-result';
            var head = '<div class="lc-result-head"><span class="lc-index">' + (idx + 1) + '</span><span>' + (res.error ? 'Invalid' : (changed ? 'Cleaned' : 'Already clean')) + '</span>' +
                (changed ? '<span class="lc-saved">-' + res.stats.occurrences + ' param' + (res.stats.occurrences !== 1 ? 's' : '') + '</span>' : '<span class="lc-saved lc-nochange">no change</span>') + '</div>';
            var origRow = '<div class="lc-url-row"><span class="lc-url-label">Original</span><div class="lc-url">' + esc(res.original) + '</div></div>';
            var cleanRow = '<div class="lc-url-row"><span class="lc-url-label">Cleaned ' + (res.error ? '' : '<span style="opacity:0.6;font-weight:400">· copy-ready</span>') + '</span><div class="lc-url cleaned" ' + (res.error ? '' : 'id="lc-cleaned-' + idx + '"') + '>' + esc(res.cleaned) + '</div>' +
                (res.removed.length ? '<div class="lc-url-removed"><i class="fa-solid fa-broom"></i> Removed: ' + res.removed.map(function (r) { return '<code>' + esc(r) + '</code>'; }).join(' ') + '</div>' : '') +
                (res.stats.total ? '<div class="lc-url-removed">Unique keys by category: ' + Object.entries(res.stats.categories).map(function (entry) {
                    return esc(entry[0] + ' (' + entry[1] + ')');
                }).join(', ') + '</div>' : '') +
                (res.candidates.length ? '<div class="lc-url-removed">Possible trackers kept: ' + res.candidates.map(function (candidate) {
                    return '<code>' + esc(candidate.name) + '</code> (' + esc(candidate.category) + ')';
                }).join(' ') + '</div>' : '') +
                (res.error ? '<div class="lc-url-removed" style="color:#ff5a5a"><i class="fa-solid fa-circle-exclamation"></i> ' + esc(res.error) + '</div>' : '') +
                '</div>';
            var actions = res.error ? '' : '<div class="lc-result-actions">' +
                '<button type="button" class="button button-outline lc-small lc-copy" data-copy="' + esc(res.cleaned) + '"><i class="fa-solid fa-copy"></i> Copy</button>' +
                '<a class="button button-outline lc-small" href="' + esc(res.cleaned) + '" target="_blank" rel="noopener"><i class="fa-solid fa-arrow-up-right-from-square"></i> Open</a>' +
                (changed ? '<button type="button" class="button button-outline lc-small lc-compare" data-idx="' + idx + '"><i class="fa-solid fa-code-compare"></i> Show diff</button>' : '') +
                '</div>';
            wrap.innerHTML = head + origRow + cleanRow + actions;
            resultsEl.appendChild(wrap);
        });
        statsEl.textContent = changedCount + ' cleaned · ' + totalRemoved + ' params removed';
        outputCard.hidden = false;
        outputCard.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'nearest' });

        // Wire copy buttons
        resultsEl.querySelectorAll('.lc-copy').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var text = btn.getAttribute('data-copy');
                copyText(text, btn);
            });
        });
    }

    function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
    function copyText(text, btn) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () { flash(btn); }).catch(function () { fallbackCopy(text, btn); });
        } else fallbackCopy(text, btn);
    }
    function fallbackCopy(text, btn) {
        var ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); flash(btn); } catch (e) {}
        document.body.removeChild(ta);
    }
    function flash(btn) {
        var orig = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-check"></i> Copied';
        btn.classList.add('copied');
        setTimeout(function () { btn.innerHTML = orig; btn.classList.remove('copied'); }, 1600);
    }

    function doClean() {
        var text = input.value.trim();
        if (!text) {
            input.focus();
            input.style.boxShadow = 'inset 0 0 0 2px #ff5a5a';
            setTimeout(function () { input.style.boxShadow = ''; }, 1200);
            return;
        }
        var opts = getOpts();
        var urls = extractUrls(text);
        if (urls.length === 0) {
            // treat whole input as one url
            urls = [text];
        }
        var results = urls.map(function (u) { return cleanSingleUrl(u, opts); });
        renderResults(results);
        // Update count badge
        countEl.textContent = urls.length + ' link' + (urls.length !== 1 ? 's' : '');

    }

    // --- Events ---
    function updateCount() {
        var text = input.value.trim();
        if (!text) { countEl.textContent = '0 links'; return; }
        var urls = extractUrls(text);
        countEl.textContent = urls.length + ' link' + (urls.length !== 1 ? 's' : '');
    }
    input.addEventListener('input', updateCount);
    input.addEventListener('paste', function () { setTimeout(updateCount, 50); });

    btnClean.addEventListener('click', doClean);
    input.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') doClean();
    });

    btnPaste.addEventListener('click', async function () {
        try {
            var text = await navigator.clipboard.readText();
            if (text) {
                input.value = text;
                updateCount();
                input.focus();
                doClean();
            }
        } catch (e) {
            input.focus();
        }
    });

    btnClear.addEventListener('click', function () {
        input.value = '';
        updateCount();
        resultsEl.innerHTML = '';
        outputCard.hidden = true;
        statsEl.textContent = '';
        input.focus();
    });

    fileInput.addEventListener('change', function () {
        var file = fileInput.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function (e) {
            input.value = e.target.result;
            updateCount();
        };
        reader.readAsText(file);
    });

    // Examples
    var examples = {
        tiktok: 'https://www.tiktok.com/@khaby.lame/video/7223456789012345678?is_from_webapp=1&sender_device=pc&web_id=7281234567890123456&is_copy_url=1',
        youtube: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abc123DEF456&feature=share&pp=ygUJaG93IHRvIA%3D%3D',
        amazon: 'https://www.amazon.de/dp/B0C1234567?tag=mytag-21&ref=sr_1_1&pf_rd_r=XYZ&pf_rd_p=123&pd_rd_w=abc&psc=1&smid=ABCDEFG',
        utm: 'https://example.com/sale?utm_source=tiktok&utm_medium=social&utm_campaign=spring_sale&utm_term=shoes&utm_content=video1&fbclid=IwAR123&gclid=abc123&ttclid=XYZ',
        bulk: 'https://www.tiktok.com/@user/video/7190000000000000001?is_from_webapp=1&sender_device=pc\nhttps://www.youtube.com/watch?v=abc123&si=track123\nhttps://www.amazon.de/dp/B0XYZ?tag=aff-21&ref=abc\nhttps://shop.example.com/?utm_source=instagram&igshid=ABC123&srsltid=XYZ'
    };
    document.querySelectorAll('.hint-example').forEach(function (btn) {
        btn.addEventListener('click', function () {
            var key = btn.getAttribute('data-example');
            var val = examples[key];
            if (val) {
                input.value = val;
                updateCount();
                doClean();
                input.focus();
            }
        });
    });

    // Options live update
    document.querySelectorAll('.lc-opt input').forEach(function (cb) {
        cb.addEventListener('change', function () {
            if (resultsEl.children.length) doClean();
        });
    });

    // Copy all / Download
    btnCopyAll.addEventListener('click', function () {
        var texts = Array.from(resultsEl.querySelectorAll('[id^="lc-cleaned-"]')).map(function (el) { return el.textContent; }).join('\n');
        if (!texts) return;
        copyText(texts, btnCopyAll);
    });
    btnDownload.addEventListener('click', function () {
        var texts = Array.from(resultsEl.querySelectorAll('[id^="lc-cleaned-"]')).map(function (el) { return el.textContent; }).join('\n');
        if (!texts) return;
        var blob = new Blob([texts], { type: 'text/plain' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a'); a.href = url; a.download = 'cleaned-links.txt'; a.click();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });

    // Handle ?url= param for share
    var params = new URLSearchParams(location.search);
    var pre = params.get('url') || params.get('q');
    if (pre) {
        input.value = pre;
        updateCount();
        doClean();
    }
    updateCount();
})();
