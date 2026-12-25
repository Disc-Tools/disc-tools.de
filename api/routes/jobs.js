// Jobs applications backend (jobs.disc-tools.de) — 2026-12-24
// Applicants submit server-side; team sets status + interview date/note.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const db = require('../db');
const authMiddleware = require('../middleware/auth');
const { resolveSession } = require('../middleware/auth');
const jwt = require('jsonwebtoken');

const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
const GUILD_ID = process.env.GUILD_ID || '1502369884322136326';
// Team roles that may review applications / open-close roles (Antonio 2026-12-24: only these three)
const TEAM_ROLE_IDS = [
  '1503064097040629891', // Founder
  '1503064197704061109', // Co-Founder
  '1548803044643176488', // Manager
];
const ROLES = ['Marketing', 'Designer', 'Translator', 'Support'];
const STATUSES = ['pending', 'review', 'interview', 'accepted', 'rejected'];

let tableReady = null;
function ensureTable() {
  if (!tableReady) {
    tableReady = (async () => {
      await db.query(`CREATE TABLE IF NOT EXISTS job_applications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        username TEXT NOT NULL,
        role TEXT NOT NULL,
        about TEXT NOT NULL DEFAULT '',
        extra_label TEXT NOT NULL DEFAULT '',
        extra TEXT NOT NULL DEFAULT '',
        time_per_week TEXT NOT NULL DEFAULT '',
        age INTEGER,
        text TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        interview_at TIMESTAMPTZ,
        team_note TEXT NOT NULL DEFAULT '',
        reviewed_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
      await db.query(`ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS age INTEGER`);
      await db.query(`CREATE INDEX IF NOT EXISTS idx_job_applications_user ON job_applications(user_id, created_at DESC)`);
      await db.query(`CREATE INDEX IF NOT EXISTS idx_job_applications_status ON job_applications(status, created_at DESC)`);
      await db.query(`CREATE TABLE IF NOT EXISTS job_roles (
        role TEXT PRIMARY KEY,
        is_open BOOLEAN NOT NULL DEFAULT TRUE,
        updated_by TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
      for (const role of ROLES) {
        await db.query(`INSERT INTO job_roles (role) VALUES ($1) ON CONFLICT (role) DO NOTHING`, [role]);
      }
    })().catch((e) => { tableReady = null; throw e; });
  }
  return tableReady;
}

function clean(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/\u0000/g, '').trim().slice(0, max);
}

function publicRow(r) {
  return {
    id: r.id, role: r.role, username: r.username, user_id: r.user_id,
    about: r.about, extra_label: r.extra_label, extra: r.extra,
    time_per_week: r.time_per_week, age: r.age ?? null, text: r.text, status: r.status,
    interview_at: r.interview_at, team_note: r.team_note,
    created_at: r.created_at, updated_at: r.updated_at,
  };
}

// Live guild-member role check via bot token (never trust JWT role claims).
const teamCache = new Map(); // userId -> {team, at}
async function isTeam(userId) {
  const hit = teamCache.get(userId);
  if (hit && Date.now() - hit.at < 60000) return hit.team;
  let team = false;
  if (BOT_TOKEN) {
    try {
      const res = await fetch(`https://discord.com/api/v10/guilds/${GUILD_ID}/members/${userId}`, {
        headers: { Authorization: `Bot ${BOT_TOKEN}` },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const m = await res.json();
        team = Array.isArray(m.roles) && m.roles.some((r) => TEAM_ROLE_IDS.includes(r));
      }
    } catch (e) {
      console.warn('[JOBS] Team role check failed:', e.message);
    }
  }
  teamCache.set(userId, { team, at: Date.now() });
  return team;
}

async function requireTeam(req, res, next) {
  if (!(await isTeam(String(req.user.id)))) {
    return res.status(403).json({ error: 'Team only' });
  }
  next();
}

async function roleStates() {
  await ensureTable();
  const { rows } = await db.query(`SELECT role, is_open FROM job_roles`);
  const map = Object.fromEntries(rows.map((r) => [r.role, r.is_open]));
  return ROLES.map((role) => ({ role, open: map[role] !== false }));
}

// Public: which roles are open (homepage cards + role pages)
router.get('/jobs/roles', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, roles: await roleStates() });
  } catch (e) {
    console.error('[JOBS] Roles failed:', e.message);
    res.status(500).json({ error: 'Could not load roles.' });
  }
});

// Team: open / close a role
router.put('/jobs/admin/roles/:role', authMiddleware, requireTeam, async (req, res) => {
  try {
    await ensureTable();
    const role = clean(req.params.role, 32);
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
    if (typeof req.body?.open !== 'boolean') return res.status(400).json({ error: 'open must be true or false' });
    await db.query(
      `INSERT INTO job_roles (role, is_open, updated_by, updated_at) VALUES ($1,$2,$3,NOW())
       ON CONFLICT (role) DO UPDATE SET is_open=$2, updated_by=$3, updated_at=NOW()`,
      [role, req.body.open, String(req.user.id)]
    );
    res.json({ ok: true, roles: await roleStates() });
  } catch (e) {
    console.error('[JOBS] Role toggle failed:', e.message);
    res.status(500).json({ error: 'Could not save.' });
  }
});

// Submit application (logged in)
router.post('/jobs/applications', authMiddleware, async (req, res) => {
  try {
    await ensureTable();
    const role = clean(req.body?.role, 32);
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
    const state = await db.query(`SELECT is_open FROM job_roles WHERE role=$1`, [role]);
    if (state.rows.length && state.rows[0].is_open === false) {
      return res.status(403).json({ error: 'This role is currently closed. Check the open roles on jobs.disc-tools.de.' });
    }
    const about = clean(req.body?.about, 2000);
    const extra = clean(req.body?.extra, 1500);
    const extraLabel = clean(req.body?.extra_label, 160);
    const time = clean(req.body?.time_per_week, 64);
    const text = clean(req.body?.text, 4000);
    if (about.length < 10) return res.status(400).json({ error: 'Please write a bit about yourself first.' });
    const age = Number(req.body?.age);
    if (!Number.isInteger(age) || age < 14 || age > 99) return res.status(400).json({ error: 'Please enter your age (14-99).' });

    const userId = String(req.user.id);
    const dup = await db.query(
      `SELECT id FROM job_applications WHERE user_id=$1 AND role=$2 AND status IN ('pending','review','interview') LIMIT 1`,
      [userId, role]
    );
    if (dup.rows.length) {
      return res.status(409).json({ error: 'You already have an open application for this role. See My applications.' });
    }
    const id = crypto.randomUUID();
    const { rows } = await db.query(
      `INSERT INTO job_applications (id,user_id,username,role,about,extra_label,extra,time_per_week,age,text)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [id, userId, clean(String(req.user.username || ''), 64) || userId, role, about, extraLabel, extra, time, age, text]
    );
    res.status(201).json({ ok: true, application: publicRow(rows[0]) });
  } catch (e) {
    console.error('[JOBS] Submit failed:', e.message);
    res.status(500).json({ error: 'Could not save application. Try again.' });
  }
});

// Own applications + status + interview date
router.get('/jobs/applications/mine', authMiddleware, async (req, res) => {
  try {
    await ensureTable();
    const { rows } = await db.query(
      `SELECT * FROM job_applications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50`,
      [String(req.user.id)]
    );
    res.json({ ok: true, applications: rows.map(publicRow) });
  } catch (e) {
    console.error('[JOBS] Mine failed:', e.message);
    res.status(500).json({ error: 'Could not load applications.' });
  }
});

// Is the logged-in user team? (frontend shows admin link only then)
router.get('/jobs/admin/me', authMiddleware, async (req, res) => {
  res.json({ ok: true, team: await isTeam(String(req.user.id)) });
});

// Team: all applications
router.get('/jobs/admin/applications', authMiddleware, requireTeam, async (req, res) => {
  try {
    await ensureTable();
    const status = clean(req.query.status, 16);
    const params = [];
    let where = '';
    if (STATUSES.includes(status)) { where = 'WHERE status=$1'; params.push(status); }
    const { rows } = await db.query(
      `SELECT * FROM job_applications ${where} ORDER BY created_at DESC LIMIT 200`, params
    );
    res.json({ ok: true, applications: rows.map(publicRow) });
  } catch (e) {
    console.error('[JOBS] Admin list failed:', e.message);
    res.status(500).json({ error: 'Could not load applications.' });
  }
});

// Team: set status + interview date + note (note is shown to the applicant)
router.put('/jobs/admin/applications/:id', authMiddleware, requireTeam, async (req, res) => {
  try {
    await ensureTable();
    const status = clean(req.body?.status, 16);
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    let interviewAt = null;
    if (req.body?.interview_at) {
      const d = new Date(req.body.interview_at);
      if (isNaN(d)) return res.status(400).json({ error: 'Invalid interview date' });
      interviewAt = d.toISOString();
    }
    const note = clean(req.body?.team_note, 1000);
    const { rows } = await db.query(
      `UPDATE job_applications SET status=$1, interview_at=$2, team_note=$3, reviewed_by=$4, updated_at=NOW()
       WHERE id=$5 RETURNING *`,
      [status, interviewAt, note, String(req.user.id), req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Application not found' });
    res.json({ ok: true, application: publicRow(rows[0]) });
  } catch (e) {
    console.error('[JOBS] Admin update failed:', e.message);
    res.status(500).json({ error: 'Could not save.' });
  }
});

// --- Backend gate for jobs /admin/ (nginx auth_request) ---
// Main auth cookies are __Host- host-only on disc-tools.de, so jobs.
// never sees them. Team members get a short handoff token from
// disc-tools.de, nginx exchanges it for a jobs-domain admin cookie.
const ADMIN_COOKIE = 'dt_jobs_admin';
function signAdmin(userId, type, expiresIn) {
  return jwt.sign({ sub: String(userId), scope: 'jobs-admin', type },
    process.env.JWT_SECRET, { expiresIn, algorithm: 'HS256' });
}
function verifyAdmin(token, type) {
  try {
    const d = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    return d.scope === 'jobs-admin' && d.type === type ? String(d.sub) : null;
  } catch { return null; }
}

// User-initiated entry (button on /no-access/ or team menu link).
router.get('/jobs/admin/enter', async (req, res) => {
  const session = await resolveSession(req);
  if (!session.user) {
    return res.redirect('https://disc-tools.de/api/auth/login?redirect=' +
      encodeURIComponent('https://disc-tools.de/api/jobs/admin/enter'));
  }
  if (!(await isTeam(String(session.user.id)))) {
    return res.redirect('https://jobs.disc-tools.de/no-access/');
  }
  const next = req.query.next === '/admin/roles/' ? '/admin/roles/' : '/admin/';
  res.set('Cache-Control', 'no-store');
  res.redirect('https://jobs.disc-tools.de' + next + '?t=' + signAdmin(session.user.id, 'handoff', '60s'));
});

// nginx auth_request target: 200 = serve /admin/, else 401 -> /no-access/
router.get('/jobs/admin/check', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  let userId = verifyAdmin(req.cookies?.[ADMIN_COOKIE] || '', 'session');
  let fresh = false;
  if (!userId) {
    try {
      const orig = new URL(req.headers['x-original-uri'] || '', 'https://jobs.disc-tools.de');
      userId = verifyAdmin(orig.searchParams.get('t') || '', 'handoff');
      fresh = !!userId;
    } catch { /* fall through to 401 */ }
  }
  if (!userId || !(await isTeam(userId))) return res.status(401).json({ error: 'Team only' });
  if (fresh) {
    res.set('Set-Cookie', ADMIN_COOKIE + '=' + signAdmin(userId, 'session', '7d') +
      '; HttpOnly; Secure; SameSite=Lax; Path=/admin/; Max-Age=604800');
  }
  res.json({ ok: true });
});

// --- Backend gate for ads /dashboard/ (nginx auth_request) ---
// Any logged-in Disc-Tools user; handoff like jobs admin above.
const ADS_COOKIE = 'dt_ads_dash';
function signAds(userId, type, expiresIn) {
  return jwt.sign({ sub: String(userId), scope: 'ads-dashboard', type },
    process.env.JWT_SECRET, { expiresIn, algorithm: 'HS256' });
}
function verifyAds(token, type) {
  try {
    const d = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    return d.scope === 'ads-dashboard' && d.type === type ? String(d.sub) : null;
  } catch { return null; }
}
router.get('/ads/dashboard/enter', async (req, res) => {
  const session = await resolveSession(req);
  if (!session.user) {
    return res.redirect('https://disc-tools.de/api/auth/login?redirect=' +
      encodeURIComponent('https://disc-tools.de/api/ads/dashboard/enter'));
  }
  res.set('Cache-Control', 'no-store');
  res.redirect('https://ads.disc-tools.de/dashboard/?t=' + signAds(session.user.id, 'handoff', '60s'));
});
router.get('/ads/dashboard/check', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  let userId = verifyAds(req.cookies?.[ADS_COOKIE] || '', 'session');
  let fresh = false;
  if (!userId) {
    try {
      const orig = new URL(req.headers['x-original-uri'] || '', 'https://ads.disc-tools.de');
      userId = verifyAds(orig.searchParams.get('t') || '', 'handoff');
      fresh = !!userId;
    } catch { /* 401 */ }
  }
  if (!userId) return res.status(401).json({ error: 'Login required' });
  if (fresh) {
    res.set('Set-Cookie', ADS_COOKIE + '=' + signAds(userId, 'session', '7d') +
      '; HttpOnly; Secure; SameSite=Lax; Path=/dashboard/; Max-Age=604800');
  }
  res.json({ ok: true });
});

// --- Backend page gates (2026-12-25 frontend-auth audit) ---
// Login-only page shells are gated in nginx via auth_request; these
// endpoints are the backend check. Cross-subdomain pages (jobs
// applications, partner portal) use the same handoff-cookie pattern
// as jobs admin / ads dashboard above, because main auth cookies
// are __Host- host-only on disc-tools.de.
function makeGate(scope, cookie, cookiePath, enterPath, targetUrl) {
  const sign = (userId, type, expiresIn) => jwt.sign(
    { sub: String(userId), scope, type }, process.env.JWT_SECRET,
    { expiresIn, algorithm: 'HS256' });
  const verify = (token, type) => {
    try {
      const d = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
      return d.scope === scope && d.type === type ? String(d.sub) : null;
    } catch { return null; }
  };
  router.get(enterPath, async (req, res) => {
    const session = await resolveSession(req);
    if (!session.user) {
      return res.redirect('https://disc-tools.de/api/auth/login?redirect=' +
        encodeURIComponent('https://disc-tools.de/api' + enterPath));
    }
    res.set('Cache-Control', 'no-store');
    res.redirect(targetUrl + '?t=' + sign(session.user.id, 'handoff', '60s'));
  });
  router.get(enterPath.replace(/\/enter$/, '/check'), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    let userId = verify(req.cookies?.[cookie] || '', 'session');
    let fresh = false;
    if (!userId) {
      try {
        const orig = new URL(req.headers['x-original-uri'] || '', targetUrl);
        userId = verify(orig.searchParams.get('t') || '', 'handoff');
        fresh = !!userId;
      } catch { /* 401 */ }
    }
    if (!userId) return res.status(401).json({ error: 'Login required' });
    if (fresh) {
      res.set('Set-Cookie', cookie + '=' + sign(userId, 'session', '7d') +
        '; HttpOnly; Secure; SameSite=Lax; Path=' + cookiePath + '; Max-Age=604800');
    }
    res.json({ ok: true });
  });
}
makeGate('jobs-applications', 'dt_jobs_apps', '/applications/',
  '/jobs/applications/enter', 'https://jobs.disc-tools.de/applications/');
makeGate('partner-portal', 'dt_partner', '/',
  '/partner-portal/enter', 'https://partner.disc-tools.de/');

// Main-site login-only pages (same host, session cookie visible):
// nginx auth_request target, 200 = logged in, else 401 -> /no-access/
router.get('/gate/main/check', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const session = await resolveSession(req);
  if (!session.user) return res.status(401).json({ error: 'Login required' });
  res.json({ ok: true });
});

module.exports = router;
