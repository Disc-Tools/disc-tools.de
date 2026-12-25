(() => {
    'use strict';
    const W = 720, H = 520; // fixed logical playfield for everyone (fair catch zone)
    const canvas = document.getElementById('xmas-canvas');
    const ctx = canvas.getContext('2d');
    const overlay = document.getElementById('xmas-overlay');
    const overlayTitle = document.getElementById('xmas-overlay-title');
    const overlayText = document.getElementById('xmas-overlay-text');
    const overlayScore = document.getElementById('xmas-overlay-score');
    const startBtn = document.getElementById('xmas-start');
    const loginBtn = document.getElementById('xmas-login');
    const statusEl = document.getElementById('xmas-status');
    const scoreEl = document.getElementById('xmas-score');
    const timeEl = document.getElementById('xmas-time');
    const livesEl = document.getElementById('xmas-lives');
    const boardEl = document.getElementById('xmas-board');
    const meEl = document.getElementById('xmas-me');
    const countdownEl = document.getElementById('xmas-countdown');
    const gameCard = document.querySelector('.xmas-game-card');

    // HiDPI scaling
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Same 720x520 logical field on every screen: the canvas is letterboxed
    // inside the stage instead of stretching, so portrait/fullscreen shape
    // gives no advantage.
    function fitCanvas() {
        const stage = canvas.parentElement;
        const immersive = document.fullscreenElement || document.webkitFullscreenElement
            || gameCard.classList.contains('xmas-immersive');
        let cssW = stage.clientWidth || W;
        let cssH = cssW * H / W;
        if (immersive && gameCard.clientHeight) {
            const hud = gameCard.querySelector('.xmas-hud');
            const availH = gameCard.clientHeight - (hud ? hud.offsetHeight : 0)
                - statusEl.offsetHeight - 76;
            if (availH > 120 && cssH > availH) {
                cssH = availH;
                cssW = cssH * W / H;
            }
        }
        canvas.style.width = Math.floor(cssW) + 'px';
        canvas.style.height = Math.floor(cssH) + 'px';
        canvas.width = W * dpr; canvas.height = H * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    let me = null, contestEnded = false, endsAt = null;
    let state = 'idle'; // idle | playing | paused | over
    let items = [], snow = [], floaters = [];
    let playerX = W / 2, targetX = W / 2, keys = {};
    let score = 0, catches = 0, golden = 0, lives = 3;
    let elapsed = 0, lastTs = 0, spawnAcc = 0, raf = 0, token = null, submitting = false;

    for (let i = 0; i < 70; i++) snow.push({ x: Math.random() * W, y: Math.random() * H, r: 1 + Math.random() * 2.2, s: 12 + Math.random() * 26, drift: Math.random() * Math.PI * 2 });

    function setStatus(html) { statusEl.innerHTML = html; }
    function fmtTime(ms) {
        const s = Math.floor(ms / 1000);
        return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    }
    function updateHud() {
        scoreEl.textContent = score;
        timeEl.textContent = fmtTime(elapsed);
        livesEl.textContent = '♥'.repeat(lives) + '♡'.repeat(3 - lives);
    }

    async function loadBoard() {
        try {
            const res = await fetch('/api/christmas/leaderboard', { cache: 'no-store' });
            if (!res.ok) throw new Error('board');
            const data = await res.json();
            me = data.me; contestEnded = data.ended; endsAt = data.endsAt;
            boardEl.replaceChildren();
            if (!data.leaderboard.length) {
                const li = document.createElement('li');
                li.textContent = 'No scores yet — be the first.';
                boardEl.append(li);
            }
            for (const row of data.leaderboard) {
                const li = document.createElement('li');
                if (/^\d{17,20}$/.test(row.userId || '')) {
                    li.className = 'xmas-board-row';
                    li.tabIndex = 0;
                    li.setAttribute('role', 'button');
                    li.setAttribute('aria-label', `View stats for ${row.username}`);
                    li.addEventListener('click', () => openPlayer(row, li));
                    li.addEventListener('keydown', e => {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPlayer(row, li); }
                    });
                }
                const rank = document.createElement('span'); rank.className = 'xmas-rank'; rank.textContent = row.rank;
                const img = document.createElement('img'); img.alt = ''; img.referrerPolicy = 'no-referrer';
                img.src = /^https:\/\/cdn\.discordapp\.com\//.test(row.avatarUrl) ? row.avatarUrl : '/static/assets/img/logo.svg';
                const name = document.createElement('span'); name.className = 'xmas-name'; name.textContent = row.username;
                const sc = document.createElement('span'); sc.className = 'xmas-score'; sc.textContent = row.bestScore;
                li.append(rank, img, name); if (row.lifetime) { li.classList.add('xmas-ineligible'); li.style.opacity='0.45'; li.style.filter='grayscale(1)'; const tag=document.createElement('span'); tag.className='xmas-winner-tag'; tag.textContent='Staff'; li.append(tag); }
                if (row.winner) { const tag = document.createElement('span'); tag.className = 'xmas-winner-tag'; tag.textContent = 'Winner'; li.append(tag); }
                li.append(sc);
                boardEl.append(li);
            }
            if (me) {
                meEl.textContent = me.bestScore != null
                    ? `Your best: ${me.bestScore} · Rank #${me.rank} · ${me.runs} ranked run${me.runs === 1 ? '' : 's'}`
                    : 'Logged in — your ranked scores will appear here.';
                loginBtn.hidden = true;
            } else if (contestEnded) {
                meEl.textContent = 'The contest has ended — the leaderboard above is final.';
                loginBtn.hidden = true;
            } else {
                meEl.textContent = 'Log in with Discord to save scores and enter the contest.';
                loginBtn.hidden = false;
            }
            updateCountdown();
            if (contestEnded && state === 'idle') {
                overlayTitle.textContent = 'Contest ended';
                overlayText.textContent = 'The leaderboard is final — top 3 win 1 month of Premium. You can still play for fun.';
            }
        } catch {
            meEl.textContent = 'Leaderboard could not be loaded.';
        }
    }


    // --- Player stats card: numbers roll in with the homepage stat-roller
    // ("gambling") animation from /static/js/stat-roller.js ---
    const playerBackdrop = document.getElementById('xmas-player-backdrop');
    const playerClose = document.getElementById('xmas-player-close');
    const playerName = document.getElementById('xmas-player-name');
    const playerRank = document.getElementById('xmas-player-rank');
    const playerAvatar = document.getElementById('xmas-player-avatar');
    const playerStatus = document.getElementById('xmas-player-status');
    const playerStats = document.getElementById('xmas-player-stats');
    let playerReturnFocus = null, playerRequest = 0;

    // Same reel technique as stat-roller.js, for text values like "2:52".
    function rollText(element, text, duration) {
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduced || typeof element.animate !== 'function' || typeof animateStat !== 'function') {
            element.textContent = text; return;
        }
        const accessible = document.createElement('span');
        accessible.className = 'stat-readable'; accessible.textContent = text;
        const reels = document.createElement('span'); reels.setAttribute('aria-hidden', 'true');
        const animations = [];
        Array.from(text).forEach((character, index) => {
            if (!/^[0-9]$/.test(character)) { reels.append(character); return; }
            const steps = 10 + Number(character);
            const viewport = document.createElement('span'); viewport.className = 'stat-digit';
            const strip = document.createElement('span'); strip.className = 'stat-reel';
            for (let step = 0; step <= steps; step++) {
                const digit = document.createElement('span');
                digit.textContent = String(step % 10); strip.append(digit);
            }
            viewport.append(strip); reels.append(viewport);
            animations.push({ strip, steps, delay: index * 65 });
        });
        element.replaceChildren(accessible, reels);
        const finished = animations.map(({ strip, steps, delay }) => strip.animate(
            [{ transform: 'translateY(0)' }, { transform: `translateY(${-steps * 100 / (steps + 1)}%)` }],
            { duration, delay, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
        ).finished);
        Promise.allSettled(finished).then(() => { element.textContent = text; });
    }

    function rollNumber(element, value, delay) {
        element.textContent = '0';
        setTimeout(() => {
            if (typeof animateStat === 'function') animateStat(element, value, 1100);
            else element.textContent = String(value);
        }, delay);
    }

    function closePlayer() {
        playerBackdrop.hidden = true;
        document.body.classList.remove('xmas-lock-scroll');
        if (playerReturnFocus) playerReturnFocus.focus();
    }
    playerClose.addEventListener('click', closePlayer);
    playerBackdrop.addEventListener('click', e => { if (e.target === playerBackdrop) closePlayer(); });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !playerBackdrop.hidden) closePlayer();
    });

    async function openPlayer(row, trigger) {
        const request = ++playerRequest;
        playerReturnFocus = trigger || document.activeElement;
        playerName.textContent = row.username;
        playerRank.textContent = `Rank #${row.rank}`;
        playerAvatar.src = /^https:\/\/cdn\.discordapp\.com\//.test(row.avatarUrl || '')
            ? row.avatarUrl.replace('size=64', 'size=128') : '/static/assets/img/logo.svg';
        playerStatus.textContent = 'Loading stats…';
        playerStats.hidden = true;
        playerBackdrop.hidden = false;
        document.body.classList.add('xmas-lock-scroll');
        playerClose.focus();
        try {
            const res = await fetch(`/api/christmas/player/${row.userId}`, { cache: 'no-store' });
            if (!res.ok) throw new Error('player');
            const data = await res.json();
            if (request !== playerRequest || playerBackdrop.hidden) return;
            playerName.textContent = data.username;
            playerRank.textContent = `Rank #${data.rank}`;
            if (/^https:\/\/cdn\.discordapp\.com\//.test(data.avatarUrl || '')) {
                playerAvatar.src = data.avatarUrl.replace('size=64', 'size=128');
            }
            playerStatus.textContent = '';
            playerStats.hidden = false;
            const cell = name => playerStats.querySelector(`[data-stat="${name}"]`);
            rollNumber(cell('bestScore'), data.bestScore, 0);
            rollNumber(cell('runs'), data.runs, 130);
            rollNumber(cell('totalCatches'), data.totalCatches, 260);
            rollNumber(cell('goldenCatches'), data.goldenCatches, 390);
            const survival = cell('bestSurvival');
            survival.textContent = '0:00';
            setTimeout(() => rollText(survival,
                data.bestSurvivalMs != null ? fmtTime(data.bestSurvivalMs) : '—', 1100), 520);
            rollNumber(cell('averageScore'), data.averageScore, 650);
            const last = cell('lastPlayed');
            last.textContent = data.lastPlayedAt
                ? new Date(data.lastPlayedAt).toLocaleDateString('en-GB',
                    { day: 'numeric', month: 'short', year: 'numeric' })
                : '—';
        } catch {
            if (request === playerRequest) playerStatus.textContent = 'Stats could not be loaded.';
        }
    }

    function updateCountdown() {
        if (!endsAt) return;
        const diff = new Date(endsAt).getTime() - Date.now();
        if (diff <= 0) { countdownEl.textContent = 'Contest ended 25 Dec 2026 (Berlin).'; return; }
        const d = Math.floor(diff / 86400000), h = Math.floor(diff % 86400000 / 3600000), m = Math.floor(diff % 3600000 / 60000);
        countdownEl.textContent = `Ends in ${d}d ${h}h ${m}m · 26 Dec 2026, 23:59 (Berlin)`;
    }
    setInterval(updateCountdown, 30000);

    // Difficulty keeps ramping past 2 minutes (2026-12-13 rebalance):
    // spawn interval 900ms -> 220ms by ~73s -> 140ms floor by ~150s,
    // hazard share 32% -> 48% by 120s -> 60% by 180s, fall speed keeps
    // rising past 110s to a ~900 cap. First ~70s unchanged.
    function spawnInterval() {
        const t = elapsed / 1000;
        if (t < 72.9) return 900 - 9.33 * t;
        return Math.max(140, 220 - (t - 72.9) * 1.04);
    }
    function spawn() {
        const t = elapsed / 1000;
        const roll = Math.random();
        const giftCut = t <= 120
            ? 0.68 - 0.16 * t / 120
            : Math.max(0.40, 0.52 - 0.12 * (t - 120) / 60);
        // Golden = 9% of gifts at every difficulty (~6% of spawns early).
        const type = roll < giftCut * 0.09 ? 'golden' : roll < giftCut ? 'gift' : roll < giftCut + 0.16 ? 'coal' : 'snowball';
        items.push({
            type, x: 36 + Math.random() * (W - 72), y: -30,
            vy: 150 + Math.min(t, 110) * 4.2 + (t > 110 ? Math.min(288, (t - 110) * 3.2) : 0) + Math.random() * 50,
            rot: (Math.random() - 0.5) * 0.6, vr: (Math.random() - 0.5) * 1.6, r: type === 'golden' ? 20 : 22
        });
    }

    function drawGift(x, y, rot, goldenGift) {
        ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
        ctx.fillStyle = goldenGift ? '#f1c40f' : '#c0392b';
        ctx.fillRect(-18, -14, 36, 30);
        ctx.fillStyle = goldenGift ? '#b7950b' : '#922b21';
        ctx.fillRect(-20, -20, 40, 9);
        ctx.fillStyle = goldenGift ? '#fff3b0' : '#f5f5f5';
        ctx.fillRect(-3, -20, 6, 36);
        ctx.beginPath(); ctx.ellipse(-7, -24, 7, 4.5, -0.5, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(7, -24, 7, 4.5, 0.5, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
    }
    function drawCoal(x, y, rot) {
        ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
        ctx.fillStyle = '#232428';
        ctx.beginPath();
        ctx.moveTo(-16, 8); ctx.lineTo(-10, -12); ctx.lineTo(4, -17); ctx.lineTo(17, -4); ctx.lineTo(13, 13); ctx.lineTo(-4, 16);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#3a3c42';
        ctx.beginPath(); ctx.moveTo(-10, -12); ctx.lineTo(4, -17); ctx.lineTo(2, -2); ctx.lineTo(-8, 0); ctx.closePath(); ctx.fill();
        ctx.restore();
    }
    function drawSnowball(x, y) {
        ctx.save(); ctx.translate(x, y);
        ctx.fillStyle = '#eef3f8'; ctx.strokeStyle = '#9db8d2'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, 0, 17, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#c9d9ea';
        ctx.beginPath(); ctx.arc(-5, -5, 4, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
    }
    function drawSanta(x) {
        const y = H - 58;
        ctx.save(); ctx.translate(x, y);
        // sack with Disc-Tools bars
        ctx.fillStyle = '#5865F2';
        ctx.beginPath(); ctx.ellipse(34, 22, 20, 24, 0.25, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.save(); ctx.translate(34, 22); ctx.rotate(0.35);
        ctx.fillRect(-9, -11, 6, 22); ctx.fillRect(2, -11, 6, 22); ctx.restore();
        // body
        ctx.fillStyle = '#c0392b';
        ctx.beginPath(); ctx.ellipse(0, 24, 27, 30, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#f5f5f5'; ctx.fillRect(-3, 2, 6, 48);
        ctx.fillStyle = '#232428'; ctx.fillRect(-24, 30, 48, 8);
        ctx.fillStyle = '#f1c40f'; ctx.fillRect(-6, 30, 12, 8);
        // beard + face
        ctx.fillStyle = '#f5f5f5';
        ctx.beginPath(); ctx.ellipse(0, -6, 20, 24, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#f2c49b';
        ctx.beginPath(); ctx.arc(0, -18, 14, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#232428';
        ctx.beginPath(); ctx.arc(-5, -20, 1.8, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(5, -20, 1.8, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#e5989b';
        ctx.beginPath(); ctx.arc(0, -14, 3, 0, Math.PI * 2); ctx.fill();
        // hat
        ctx.fillStyle = '#c0392b';
        ctx.beginPath(); ctx.moveTo(-16, -28); ctx.quadraticCurveTo(2, -52, 22, -40); ctx.quadraticCurveTo(10, -34, 15, -27); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#f5f5f5'; ctx.fillRect(-17, -31, 34, 8);
        ctx.beginPath(); ctx.arc(23, -39, 6, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
    }

    function draw(dt) {
        ctx.fillStyle = '#0a0d13'; ctx.fillRect(0, 0, W, H);
        // ground snow
        ctx.fillStyle = '#12161f'; ctx.fillRect(0, H - 26, W, 26);
        ctx.fillStyle = '#1a2130';
        for (let x = 0; x < W; x += 90) { ctx.beginPath(); ctx.ellipse(x + 40, H - 24, 58, 12, 0, Math.PI, Math.PI * 2); ctx.fill(); }
        // falling snow
        ctx.fillStyle = 'rgba(238,243,248,.75)';
        for (const flake of snow) {
            if (state === 'playing') {
                flake.y += flake.s * dt; flake.x += Math.sin(flake.drift += dt) * 9 * dt;
                if (flake.y > H) { flake.y = -4; flake.x = Math.random() * W; }
            }
            ctx.beginPath(); ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2); ctx.fill();
        }
        for (const item of items) {
            if (item.type === 'gift' || item.type === 'golden') drawGift(item.x, item.y, item.rot, item.type === 'golden');
            else if (item.type === 'coal') drawCoal(item.x, item.y, item.rot);
            else drawSnowball(item.x, item.y);
        }
        drawSanta(playerX);
        ctx.font = '800 20px system-ui, sans-serif'; ctx.textAlign = 'center';
        for (const f of floaters) {
            ctx.globalAlpha = Math.max(0, 1 - f.age / 0.8);
            ctx.fillStyle = f.color; ctx.fillText(f.text, f.x, f.y - f.age * 46);
        }
        ctx.globalAlpha = 1;
    }

    function loop(ts) {
        if (state !== 'playing') return;
        const dt = Math.min(0.05, (ts - lastTs) / 1000 || 0);
        lastTs = ts;
        elapsed += dt * 1000;
        if (keys.ArrowLeft || keys.a) targetX -= 560 * dt;
        if (keys.ArrowRight || keys.d) targetX += 560 * dt;
        targetX = Math.max(40, Math.min(W - 40, targetX));
        playerX += (targetX - playerX) * Math.min(1, dt * 16);

        spawnAcc += dt * 1000;
        while (spawnAcc >= spawnInterval()) { spawnAcc -= spawnInterval(); spawn(); }

        const catchY = H - 92;
        items = items.filter(item => {
            item.y += item.vy * dt; item.rot += item.vr * dt;
            const caught = item.y > catchY - 8 && item.y < catchY + 42 && Math.abs(item.x - playerX) < 46;
            if (caught) {
                if (item.type === 'gift' || item.type === 'golden') {
                    const points = item.type === 'golden' ? 50 : 10;
                    score += points; catches++; if (item.type === 'golden') golden++;
                    floaters.push({ x: item.x, y: item.y, text: '+' + points, color: item.type === 'golden' ? '#f1c40f' : '#57f287', age: 0 });
                } else {
                    lives--;
                    floaters.push({ x: item.x, y: item.y, text: '-1 ♥', color: '#ed4245', age: 0 });
                    if (lives <= 0) endGame();
                }
                updateHud();
                return false;
            }
            return item.y < H + 40;
        });
        for (const f of floaters) f.age += dt;
        floaters = floaters.filter(f => f.age < 0.8);
        draw(dt);
        updateHud();
        if (state === 'playing') raf = requestAnimationFrame(loop);
    }

    async function startGame() {
        if (state === 'playing' || submitting) return;
        token = null;
        if (me && !contestEnded) {
            startBtn.disabled = true;
            try {
                const res = await fetch('/api/christmas/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) { exitFullscreen(); setStatus(data.error || 'Could not start a ranked run. Try again in a bit.'); startBtn.disabled = false; return; }
                token = data.token;
            } catch { exitFullscreen(); setStatus('Network hiccup — ranked run not started. Try again.'); startBtn.disabled = false; return; }
            startBtn.disabled = false;
        }
        items = []; floaters = []; score = 0; catches = 0; golden = 0; lives = 3;
        elapsed = 0; spawnAcc = 350; playerX = targetX = W / 2;
        state = 'playing';
        overlay.hidden = true;
        setStatus(me && !contestEnded ? 'Ranked run — good luck!' : contestEnded ? 'Contest ended — playing for fun.' : 'Demo run — <a href="/api/auth/login?redirect=/christmas/">log in</a> to save your score.');
        updateHud();
        lastTs = performance.now();
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(loop);
    }

    // Fullscreen on start (must be called inside the click/key gesture).
    // iOS Safari has no element fullscreen: fall back to an immersive
    // fixed overlay that locks page scroll while playing.
    function enterFullscreen() {
        try {
            const req = gameCard.requestFullscreen || gameCard.webkitRequestFullscreen;
            if (req) {
                const result = req.call(gameCard);
                if (result && result.catch) result.catch(() => immersiveFallback());
            } else immersiveFallback();
        } catch { immersiveFallback(); }
    }
    function immersiveFallback() {
        gameCard.classList.add('xmas-immersive');
        document.body.classList.add('xmas-lock-scroll');
        gameCard.scrollIntoView({ block: 'start' });
        fitCanvas(); draw(0);
    }
    function exitFullscreen() {
        gameCard.classList.remove('xmas-immersive');
        document.body.classList.remove('xmas-lock-scroll');
        setTimeout(() => { fitCanvas(); draw(0); }, 60);
        if (document.fullscreenElement || document.webkitFullscreenElement) {
            const exit = document.exitFullscreen || document.webkitExitFullscreen;
            if (exit) { const r = exit.call(document); if (r && r.catch) r.catch(() => {}); }
        }
    }
    document.addEventListener('fullscreenchange', () => {
        fitCanvas(); draw(0);
        // User pressed Esc mid-run: pause so the run isn't lost.
        if (!document.fullscreenElement && state === 'playing') pauseGame();
    });
    document.addEventListener('webkitfullscreenchange', () => { fitCanvas(); draw(0); });
    window.addEventListener('resize', () => { fitCanvas(); draw(0); });

    async function endGame() {
        if (state !== 'playing') return;
        state = 'over';
        exitFullscreen();
        cancelAnimationFrame(raf);
        draw(0); updateHud();
        overlayTitle.textContent = 'Out of lives!';
        overlayScore.hidden = false;
        overlayScore.textContent = score;
        startBtn.textContent = 'Play again';
        overlay.hidden = false;
        if (!token) {
            overlayText.textContent = me
                ? 'That was a fun run — ranked scores are closed.'
                : 'Demo score — log in with Discord and play again to enter the leaderboard and win Premium.';
            return;
        }
        overlayText.textContent = 'Saving your score…';
        submitting = true;
        try {
            const res = await fetch('/api/christmas/submit', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token, score, catches, golden, livesLost: 3 - lives, durationMs: Math.round(elapsed) })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.accepted) {
                overlayText.textContent = data.isBest
                    ? `New personal best! Rank #${data.rank} on the leaderboard.`
                    : `Saved. Your best is ${data.bestScore} (rank #${data.rank}).`;
            } else {
                overlayText.textContent = data.error || 'Score could not be saved.';
            }
        } catch {
            overlayText.textContent = 'Score could not be saved — network hiccup.';
        } finally {
            submitting = false; token = null;
            loadBoard();
        }
    }

    function pauseGame() {
        if (state !== 'playing') return;
        state = 'paused';
        cancelAnimationFrame(raf);
        overlayTitle.textContent = 'Paused';
        overlayScore.hidden = true;
        overlayText.textContent = 'Tab lost focus, so the run paused too. Ready when you are.';
        startBtn.textContent = 'Resume';
        overlay.hidden = false;
    }
    function resumeGame() {
        state = 'playing';
        overlay.hidden = true;
        lastTs = performance.now();
        raf = requestAnimationFrame(loop);
    }

    startBtn.addEventListener('click', () => { enterFullscreen(); if (state === 'paused') resumeGame(); else startGame(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });
    window.addEventListener('blur', pauseGame);

    function pointerX(event) {
        const rect = canvas.getBoundingClientRect();
        return (event.clientX - rect.left) / rect.width * W;
    }
    canvas.addEventListener('pointermove', event => { targetX = Math.max(40, Math.min(W - 40, pointerX(event))); });
    canvas.addEventListener('pointerdown', event => { targetX = Math.max(40, Math.min(W - 40, pointerX(event))); });
    window.addEventListener('keydown', event => {
        keys[event.key] = true;
        if (['ArrowLeft', 'ArrowRight', ' '].includes(event.key) && state === 'playing') event.preventDefault();
        if (event.key === ' ' && state !== 'playing') { event.preventDefault(); enterFullscreen(); if (state === 'paused') resumeGame(); else startGame(); }
    });
    window.addEventListener('keyup', event => { keys[event.key] = false; });

    fitCanvas();
    updateHud();
    draw(0);
    loadBoard();
})();
