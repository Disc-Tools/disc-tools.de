/* Disc-Tools Christmas snow — lightweight canvas overlay.
   Auto-disables after 1 Jan 2027. Respects prefers-reduced-motion. */
(function () {
  'use strict';
  if (new Date() >= new Date('2027-01-01T00:00:00+01:00')) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (document.getElementById('dt-snow')) return;

  function start() {
    var canvas = document.createElement('canvas');
    canvas.id = 'dt-snow';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9998;';
    document.body.appendChild(canvas);
    var ctx = canvas.getContext('2d');
    var W = 0, H = 0, flakes = [], raf = null, running = true;

    function resize() {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth; H = window.innerHeight;
      canvas.width = W * dpr; canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var count = W < 640 ? 55 : 110;
      flakes = [];
      for (var i = 0; i < count; i++) flakes.push(spawn(true));
    }
    function spawn(anywhere) {
      return {
        x: Math.random() * W,
        y: anywhere ? Math.random() * H : -10,
        r: 1 + Math.random() * 2.6,
        speed: 0.45 + Math.random() * 1.15,
        drift: Math.random() * Math.PI * 2,
        driftSpeed: 0.004 + Math.random() * 0.012,
        opacity: 0.35 + Math.random() * 0.6
      };
    }
    function frame() {
      if (!running) return;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      for (var i = 0; i < flakes.length; i++) {
        var f = flakes[i];
        f.y += f.speed;
        f.drift += f.driftSpeed;
        f.x += Math.sin(f.drift) * 0.55;
        if (f.y > H + 10) flakes[i] = spawn(false);
        if (f.x > W + 10) f.x = -10;
        if (f.x < -10) f.x = W + 10;
        ctx.globalAlpha = f.opacity;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(frame);
    }
    document.addEventListener('visibilitychange', function () {
      running = !document.hidden;
      if (running) raf = requestAnimationFrame(frame);
      else if (raf) cancelAnimationFrame(raf);
    });
    window.addEventListener('resize', resize);
    resize();
    raf = requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
