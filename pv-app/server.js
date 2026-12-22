const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const L = require('./lib');

const need = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'ADMIN_USER', 'ADMIN_PASSWORD', 'JWT_SECRET'];
const missing = need.filter(k => !process.env[k]);
if (missing.length) { console.error('Missing environment variables: ' + missing.join(', ')); process.exit(1); }
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ADMIN_USER, ADMIN_PASSWORD, JWT_SECRET } = process.env;
const TZ = process.env.APP_TIMEZONE || 'Asia/Manila';
const PROD = process.env.NODE_ENV === 'production';

// Service-role key stays on the server only. Never send it to the browser.
const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const app = express();
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  next();
});
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

/* ---------- auth (single admin from env vars, JWT in httpOnly cookie) ---------- */
const sha = s => crypto.createHash('sha256').update(String(s == null ? '' : s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in 15 minutes.' } });

// Roles: the ADMIN_USER / ADMIN_PASSWORD from Render is the admin (full access).
// Everyone else is a "user" stored in the Supabase table app_users (hashed passwords)
// and can only create, view and print vouchers.
const ah = fn => (req, res) => fn(req, res).catch(e => { console.error(e); res.status(500).json({ error: 'Database error. Check the server logs.' }); });
const hashPw = pw => { const salt = crypto.randomBytes(16); return 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync(String(pw), salt, 32).toString('hex'); };
const checkPw = (pw, stored) => {
  const [alg, salt, hash] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const a = crypto.scryptSync(String(pw == null ? '' : pw), Buffer.from(salt, 'hex'), 32), b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const normName = v => String(v == null ? '' : v).trim().toLowerCase();

app.post('/api/login', loginLimiter, ah(async (req, res) => {
  const { username, password } = req.body || {};
  let who = null;
  if (same(username, ADMIN_USER) & same(password, ADMIN_PASSWORD)) who = { u: ADMIN_USER, r: 'admin' };
  else if (normName(username) && normName(username) !== normName(ADMIN_USER)) {
    const { data, error } = await db.from('app_users').select('*').eq('username_lower', normName(username)).maybeSingle();
    if (error) throw error;
    if (checkPw(password, data && data.pass_hash) && data) who = { u: data.username, r: 'user', id: data.id };
  }
  if (!who) return res.status(401).json({ error: 'Wrong username or password.' });
  const token = jwt.sign(who, JWT_SECRET, { expiresIn: '7d' });
  res.cookie('pv_session', token, { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 7 * 864e5 });
  res.json({ ok: true, role: who.r });
}));
app.post('/api/logout', (req, res) => { res.clearCookie('pv_session'); res.json({ ok: true }); });
async function auth(req, res, next) {
  try {
    const t = jwt.verify(req.cookies.pv_session, JWT_SECRET);
    if (t.r === 'admin') { if (t.u !== ADMIN_USER) throw new Error('admin changed'); }
    else { // a removed user is signed out immediately
      const { data, error } = await db.from('app_users').select('id,department_id').eq('id', t.id).maybeSingle();
      if (error) return res.status(500).json({ error: 'Database error. Check the server logs.' });
      if (!data) throw new Error('user removed');
      req.dept = data.department_id || '';
    }
    req.who = { name: t.u, role: t.r === 'admin' ? 'admin' : 'user', dept: req.dept || '' };
    next();
  } catch (e) { res.status(401).json({ error: 'Not signed in.' }); }
}
const adminOnly = (req, res, next) => req.who && req.who.role === 'admin' ? next() : res.status(403).json({ error: 'Admin access only.' });
const isUser = req => req.who.role !== 'admin';
const mine = (req, departmentId) => !isUser(req) || (!!req.who.dept && departmentId === req.who.dept);
app.get('/api/me', auth, ah(async (req, res) => {
  const d = isUser(req) ? (await allDepartments()).find(x => x.id === req.who.dept) : null;
  res.json({ ok: true, role: req.who.role, name: req.who.name, department: d ? d.name : '' });
}));

/* ---------- data helpers ---------- */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cleanName = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const cleanCat = v => cleanName(v).slice(0, 80);
const MAX_LINES = 10;

async function pageAll(build) { // Supabase returns max 1000 rows per request, so page through
  const out = [];
  for (let start = 0; ; start += 1000) {
    const { data, error } = await build(start, start + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}
const allDepartments = () => pageAll((a, b) => db.from('departments').select('*').order('name_lower', { ascending: true }).range(a, b));
const allRequesters = () => pageAll((a, b) => db.from('requesters').select('*').order('name_lower', { ascending: true }).range(a, b));
const allLines = () => pageAll((a, b) => db.from('voucher_lines').select('*').order('sort', { ascending: true }).order('created_at', { ascending: true }).order('id', { ascending: true }).range(a, b));

const toApi = (r, lines, dm) => {
  let ls = (lines || []).map(l => ({ id: l.id, category: l.category || 'Uncategorized', cents: Number(l.amount_cents), note: l.note || '' }));
  if (!ls.length) ls = [{ id: '', category: r.category || 'Uncategorized', cents: Number(r.amount_cents), note: '' }];
  return {
    id: r.id, pv: r.pv_no, date: r.voucher_date, cents: Number(r.amount_cents), words: r.amount_words,
    purpose: r.purpose || '', requester: r.requester || '', requesterId: r.requester_id || '',
    departmentId: r.department_id || '', department: (dm && dm.get(r.department_id)) || '',
    category: ls.length === 1 ? ls[0].category : 'Multiple', lines: ls,
    status: r.status === 'void' ? 'void' : 'active', voidReason: r.void_reason || '', voidedAt: r.voided_at || '', voidedBy: r.voided_by || '',
    createdAt: r.created_at,
    voidRequest: r.void_req_status ? { status: r.void_req_status, reason: r.void_req_reason || '', by: r.void_req_by || '', at: r.void_req_at || '', note: r.void_req_note || '' } : null
  };
};

async function getSettings() {
  const { data, error } = await db.from('settings').select('*').eq('id', 1).maybeSingle();
  if (error) throw error;
  return { seed: (data && data.seed) || '', reset: !data || data.reset_monthly !== false };
}
// Highest PV sequence number, optionally narrowed by a filter (e.g. one month). Voided vouchers count: numbers are never reused.
async function topSeq(narrow) {
  let q = db.from('vouchers').select('pv_seq').not('pv_seq', 'is', null);
  if (narrow) q = narrow(q);
  const { data, error } = await q.order('pv_seq', { ascending: false }).limit(1);
  if (error) throw error;
  return data && data[0] ? Number(data[0].pv_seq) : 0;
}
// Next number is based on the voucher's own month, so backdated vouchers number correctly
async function nextNumber(date, s) {
  const [y, m] = date.split('-').map(Number);
  const monthMax = await topSeq(q => q.eq('pv_year', y).eq('pv_month', m));
  const globalMax = s.reset ? 0 : await topSeq();
  return L.nextPV({ monthMax, globalMax, seed: s.seed, reset: s.reset, date });
}

// Sorting / filtering. Every sort is chronological by PV No. as the tie-breaker.
const PVCOLS = ['pv_year', 'pv_month', 'pv_seq'];
const SORTS = {
  pv: PVCOLS,
  date: ['voucher_date', ...PVCOLS],
  requester: ['requester_norm', 'voucher_date', ...PVCOLS],
  amount: ['amount_cents', ...PVCOLS]
};
const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
function listParams(q) {
  q = q || {};
  return {
    sort: SORTS[q.sort] ? q.sort : 'pv',
    asc: String(q.dir || 'asc').toLowerCase() !== 'desc',   // default: oldest first
    requester: String(q.requester || '').trim().toLowerCase(),
    from: isDay(String(q.from || '')) ? String(q.from) : '',
    to: isDay(String(q.to || '')) ? String(q.to) : '',
    status: ['active', 'void', 'pending'].includes(q.status) ? q.status : '',
    department: UUID.test(String(q.department || '')) ? String(q.department) : ''
  };
}
async function allVouchers(params) {
  const p = listParams(params);
  const rows = await pageAll((a, b) => {
    let q = db.from('vouchers').select('*');
    if (p.requester) q = q.eq('requester_norm', p.requester);
    if (p.from) q = q.gte('voucher_date', p.from);
    if (p.to) q = q.lte('voucher_date', p.to);
    if (p.status === 'pending') q = q.eq('status', 'active').eq('void_req_status', 'pending');
    else if (p.status) q = q.eq('status', p.status);
    if (p.department) q = q.eq('department_id', p.department);
    for (const c of SORTS[p.sort]) q = q.order(c, { ascending: p.asc, nullsFirst: false });
    return q.order('created_at', { ascending: p.asc }).order('id', { ascending: p.asc }).range(a, b);
  });
  const byV = new Map();
  for (const l of await allLines()) { if (!byV.has(l.voucher_id)) byV.set(l.voucher_id, []); byV.get(l.voucher_id).push(l); }
  const dm = new Map((await allDepartments()).map(d => [d.id, d.name]));
  return rows.map(r => toApi(r, byV.get(r.id), dm));
}

async function catMap() { // lowercase -> first-used spelling
  const m = new Map();
  for (const l of await allLines()) { const c = cleanCat(l.category); if (c && !m.has(c.toLowerCase())) m.set(c.toLowerCase(), c); }
  return m;
}
const canon = (m, v) => { const c = cleanCat(v) || 'Uncategorized'; return m.get(c.toLowerCase()) || c; };

// Change the category of vouchers that have a single account line and are not voided.
async function setCategory(ids, category) {
  const { data: vs, error } = await db.from('vouchers').select('id,status').in('id', ids);
  if (error) throw error;
  const live = vs.filter(v => v.status !== 'void').map(v => v.id);
  if (!live.length) return 0;
  const { data: ls, error: e2 } = await db.from('voucher_lines').select('*').in('voucher_id', live);
  if (e2) throw e2;
  const cnt = new Map(); ls.forEach(l => cnt.set(l.voucher_id, (cnt.get(l.voucher_id) || 0) + 1));
  const single = live.filter(id => (cnt.get(id) || 0) <= 1);
  if (!single.length) return 0;
  const lineIds = ls.filter(l => single.includes(l.voucher_id)).map(l => l.id);
  if (lineIds.length) { const r = await db.from('voucher_lines').update({ category }).in('id', lineIds); if (r.error) throw r.error; }
  const r2 = await db.from('vouchers').update({ category }).in('id', single);
  if (r2.error) throw r2.error;
  return single.length;
}

/* ---------- API ---------- */
app.get('/api/vouchers', auth, ah(async (req, res) => {
  if (isUser(req) && !req.who.dept) return res.json([]); // no department assigned: sees nothing
  res.json(await allVouchers(isUser(req) ? Object.assign({}, req.query, { department: req.who.dept }) : req.query));
}));

app.get('/api/next-pv', auth, ah(async (req, res) => {
  const date = isDay(String(req.query.date || '')) ? String(req.query.date) : L.today(TZ);
  res.json({ pv: await nextNumber(date, await getSettings()) });
}));

app.post('/api/vouchers', auth, ah(async (req, res) => {
  const b = req.body || {};
  const purpose = String(b.purpose || '').trim().slice(0, 1000);
  const name = cleanName(b.requester).slice(0, 200);
  const date = b.date ? String(b.date) : L.today(TZ);
  const manual = isUser(req) ? '' : String(b.pv || '').trim().slice(0, 40); // only the admin may type a number
  const raw = Array.isArray(b.lines) && b.lines.length ? b.lines : [{ category: b.category, amount: b.amount }];
  if (!purpose || !name) return res.status(400).json({ error: 'Purpose and requester are required.' });
  if (raw.length > MAX_LINES) return res.status(400).json({ error: 'A voucher can have at most ' + MAX_LINES + ' accounts.' });
  if (!isDay(date)) return res.status(400).json({ error: 'Invalid date.' });

  const cm = await catMap(), lines = [];
  for (const l of raw) {
    const cents = L.parseCents(l && l.amount), cat = cleanCat(l && l.category);
    if (!Number.isFinite(cents)) return res.status(400).json({ error: 'Enter a valid amount greater than zero' + (raw.length > 1 ? ' for every account.' : '.') });
    if (raw.length > 1 && !cat) return res.status(400).json({ error: 'Enter a category for every account.' });
    lines.push({ category: canon(cm, cat), amount_cents: cents, note: cleanName(l && l.note).slice(0, 200) });
  }
  const total = lines.reduce((a, l) => a + l.amount_cents, 0);
  if (!Number.isSafeInteger(total) || total >= 1e14) return res.status(400).json({ error: 'The total amount is too large.' });

  const { data: rq, error: re } = await db.from('requesters').select('*').eq('name_lower', name.toLowerCase()).maybeSingle();
  if (re) throw re;
  if (!rq) return res.status(400).json({ error: 'Requester "' + name + '" is not in the requester list. Ask the admin to add them in Settings.' });
  if (rq.active === false) return res.status(400).json({ error: rq.name + ' is no longer an active requester.' });

  if (!mine(req, rq.department_id)) return res.status(403).json({ error: 'You can only make vouchers for your own department.' });

  const s = await getSettings();
  for (let i = 0; i < 6; i++) { // retry if two requests grab the same number
    const pv = manual || await nextNumber(date, s);
    const { data, error } = await db.from('vouchers')
      .insert({ pv_no: pv, voucher_date: date, amount_cents: total, amount_words: L.amtWords(total), purpose, requester: rq.name, requester_id: rq.id, department_id: rq.department_id, category: lines.length === 1 ? lines[0].category : 'Multiple', status: 'active' })
      .select().single();
    if (!error) {
      const ins = await db.from('voucher_lines').insert(lines.map((l, n) => Object.assign({ voucher_id: data.id, sort: n }, l)));
      if (ins.error) throw ins.error;
      const dm = new Map((await allDepartments()).map(d => [d.id, d.name]));
      return res.status(201).json(toApi(data, lines.map((l, n) => Object.assign({ id: 'n' + n }, l)), dm));
    }
    if (error.code === '23505') {
      if (manual) return res.status(409).json({ error: 'PV No. ' + pv + ' already exists.' });
      continue;
    }
    throw error;
  }
  res.status(409).json({ error: 'Could not assign a PV number. Please try again.' });
}));

// Vouchers are never deleted. The admin voids them, and a reason is required.
app.post('/api/vouchers/:id/void', auth, adminOnly, ah(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const reason = cleanName((req.body || {}).reason).slice(0, 500);
  if (reason.length < 5) return res.status(400).json({ error: 'A reason (at least 5 characters) is required to void a voucher.' });
  const { data: v, error } = await db.from('vouchers').select('id,status,void_req_status').eq('id', req.params.id).maybeSingle();
  if (error) throw error;
  if (!v) return res.status(404).json({ error: 'Voucher not found.' });
  if (v.status === 'void') return res.status(409).json({ error: 'This voucher is already voided.' });
  const up = await db.from('vouchers').update({ status: 'void', void_reason: reason, voided_at: new Date().toISOString(), voided_by: req.who.name, void_req_status: v.void_req_status === 'pending' ? 'approved' : v.void_req_status || null }).eq('id', req.params.id).eq('status', 'active');
  if (up.error) throw up.error;
  res.json({ ok: true });
}));

// Users ask for a void; only the admin can approve or reject it.
app.post('/api/vouchers/:id/void-request', auth, ah(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const reason = cleanName((req.body || {}).reason).slice(0, 500);
  if (reason.length < 5) return res.status(400).json({ error: 'A reason (at least 5 characters) is required.' });
  const { data: v, error } = await db.from('vouchers').select('id,status,department_id,void_req_status').eq('id', req.params.id).maybeSingle();
  if (error) throw error;
  if (!v || !mine(req, v.department_id)) return res.status(404).json({ error: 'Voucher not found.' });
  if (v.status === 'void') return res.status(409).json({ error: 'This voucher is already voided.' });
  if (v.void_req_status === 'pending') return res.status(409).json({ error: 'A void request is already waiting for the admin.' });
  const up = await db.from('vouchers').update({ void_req_status: 'pending', void_req_reason: reason, void_req_by: req.who.name, void_req_at: new Date().toISOString(), void_req_note: null }).eq('id', v.id);
  if (up.error) throw up.error;
  res.json({ ok: true });
}));
app.post('/api/vouchers/:id/void-request/:action', auth, adminOnly, ah(async (req, res) => {
  const { id, action } = req.params;
  if (!UUID.test(id) || !['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'Bad request.' });
  const { data: v, error } = await db.from('vouchers').select('id,status,void_req_status,void_req_reason').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!v || v.status === 'void' || v.void_req_status !== 'pending') return res.status(409).json({ error: 'There is no pending void request for this voucher.' });
  const patch = action === 'approve'
    ? { status: 'void', void_reason: v.void_req_reason, voided_at: new Date().toISOString(), voided_by: req.who.name, void_req_status: 'approved' }
    : { void_req_status: 'rejected', void_req_note: cleanName((req.body || {}).note).slice(0, 500) || null };
  const up = await db.from('vouchers').update(patch).eq('id', id).eq('status', 'active');
  if (up.error) throw up.error;
  res.json({ ok: true });
}));

app.patch('/api/vouchers/:id', auth, adminOnly, ah(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  if (!cleanCat((req.body || {}).category)) return res.status(400).json({ error: 'Enter a category.' });
  const category = canon(await catMap(), req.body.category);
  if (!await setCategory([req.params.id], category)) return res.status(409).json({ error: 'A voided or split voucher cannot be edited here.' });
  res.json({ ok: true, category });
}));
app.post('/api/vouchers-category', auth, adminOnly, ah(async (req, res) => {
  const ids = Array.isArray((req.body || {}).ids) ? req.body.ids.filter(i => UUID.test(i)).slice(0, 500) : [];
  if (!ids.length || !cleanCat(req.body.category)) return res.status(400).json({ error: 'Select vouchers and enter a category.' });
  const category = canon(await catMap(), req.body.category);
  res.json({ ok: true, category, updated: await setCategory(ids, category), selected: ids.length });
}));

app.get('/api/settings', auth, ah(async (req, res) => res.json(await getSettings())));
app.put('/api/settings', auth, adminOnly, ah(async (req, res) => {
  const seed = String((req.body || {}).seed || '').trim().slice(0, 40);
  const reset = (req.body || {}).reset !== false;
  const { error } = await db.from('settings').upsert({ id: 1, seed, reset_monthly: reset });
  if (error) throw error;
  res.json({ seed, reset });
}));

// Admin tags vouchers with the department they belong to (also decides which users can see them).
app.post('/api/vouchers-department', auth, adminOnly, ah(async (req, res) => {
  const b = req.body || {};
  const ids = Array.isArray(b.ids) ? b.ids.filter(i => UUID.test(i)).slice(0, 500) : [];
  if (!ids.length || !await deptOk(b.departmentId)) return res.status(400).json({ error: 'Select vouchers and an active department.' });
  const { error } = await db.from('vouchers').update({ department_id: b.departmentId }).in('id', ids);
  if (error) throw error;
  res.json({ ok: true, updated: ids.length });
}));

/* ---------- departments and requesters ---------- */
const deptApi = d => ({ id: d.id, name: d.name, active: d.active !== false });
app.get('/api/departments', auth, ah(async (req, res) => res.json((await allDepartments()).filter(d => mine(req, d.id)).map(deptApi))));
app.post('/api/departments', auth, adminOnly, ah(async (req, res) => {
  const name = cleanName((req.body || {}).name);
  if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'Department name: 2-60 characters.' });
  const { data, error } = await db.from('departments').insert({ name, name_lower: name.toLowerCase(), active: true }).select().single();
  if (error) { if (error.code === '23505') return res.status(409).json({ error: 'That department already exists.' }); throw error; }
  res.status(201).json(deptApi(data));
}));
app.patch('/api/departments/:id', auth, adminOnly, ah(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const b = req.body || {}, patch = {};
  if (b.name !== undefined) {
    const name = cleanName(b.name);
    if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'Department name: 2-60 characters.' });
    patch.name = name; patch.name_lower = name.toLowerCase();
  }
  if (b.active !== undefined) {
    patch.active = !!b.active;
    if (!patch.active) {
      const { data, error } = await db.from('requesters').select('id').eq('department_id', req.params.id).eq('active', true).limit(1);
      if (error) throw error;
      if (data.length) return res.status(409).json({ error: 'Move or deactivate this department\'s requesters first.' });
    }
  }
  if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to change.' });
  const { error } = await db.from('departments').update(patch).eq('id', req.params.id);
  if (error) { if (error.code === '23505') return res.status(409).json({ error: 'That department already exists.' }); throw error; }
  res.json({ ok: true });
}));

const reqApi = (r, dm) => ({ id: r.id, name: r.name, departmentId: r.department_id, department: (dm && dm.get(r.department_id)) || '', active: r.active !== false });
app.get('/api/requesters', auth, ah(async (req, res) => {
  const dm = new Map((await allDepartments()).map(d => [d.id, d.name]));
  res.json((await allRequesters()).filter(r => mine(req, r.department_id)).map(r => reqApi(r, dm)));
}));
async function deptOk(id) {
  if (!UUID.test(String(id || ''))) return false;
  const { data, error } = await db.from('departments').select('id,active').eq('id', id).maybeSingle();
  if (error) throw error;
  return !!data && data.active !== false;
}
app.post('/api/requesters', auth, adminOnly, ah(async (req, res) => {
  const name = cleanName((req.body || {}).name), departmentId = (req.body || {}).departmentId;
  if (name.length < 2 || name.length > 100) return res.status(400).json({ error: 'Requester name: 2-100 characters.' });
  if (!await deptOk(departmentId)) return res.status(400).json({ error: 'Choose an active department.' });
  const { data, error } = await db.from('requesters').insert({ name, name_lower: name.toLowerCase(), department_id: departmentId, active: true }).select().single();
  if (error) { if (error.code === '23505') return res.status(409).json({ error: 'That requester already exists.' }); throw error; }
  res.status(201).json(reqApi(data));
}));
app.patch('/api/requesters/:id', auth, adminOnly, ah(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const b = req.body || {}, patch = {};
  if (b.name !== undefined) {
    const name = cleanName(b.name);
    if (name.length < 2 || name.length > 100) return res.status(400).json({ error: 'Requester name: 2-100 characters.' });
    patch.name = name; patch.name_lower = name.toLowerCase();
  }
  if (b.departmentId !== undefined) {
    if (!await deptOk(b.departmentId)) return res.status(400).json({ error: 'Choose an active department.' });
    patch.department_id = b.departmentId;
  }
  if (b.active !== undefined) patch.active = !!b.active;
  if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to change.' });
  const { error } = await db.from('requesters').update(patch).eq('id', req.params.id);
  if (error) { if (error.code === '23505') return res.status(409).json({ error: 'That requester already exists.' }); throw error; }
  // A rename corrects the name on that person's past vouchers too. Their department on old vouchers does not change.
  if (patch.name) { const u = await db.from('vouchers').update({ requester: patch.name }).eq('requester_id', req.params.id); if (u.error) throw u.error; }
  res.json({ ok: true });
}));

/* ---------- exports, backup, restore (admin only) ---------- */
const day = () => L.today(TZ);
app.get('/api/export.csv', auth, adminOnly, ah(async (req, res) => {
  const q = v => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  const rows = [['PV No.', 'Date', 'Requested by', 'Department', 'Status', 'Category', 'Amount', 'Voucher total', 'Purpose', 'Amount in Words', 'Void reason', 'Voided at', 'Voided by', 'Generated at']];
  for (const v of await allVouchers(req.query))
    for (const l of v.lines)
      rows.push([v.pv, v.date, v.requester, v.department, v.status === 'void' ? 'VOID' : 'Active', l.category, (l.cents / 100).toFixed(2), (v.cents / 100).toFixed(2), v.purpose, v.words, v.voidReason, v.voidedAt, v.voidedBy, v.createdAt]);
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="PV-log-' + day() + '.csv"' });
  res.send('\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n'));
}));
app.get('/api/backup.json', auth, adminOnly, ah(async (req, res) => {
  res.set({ 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="PV-backup-' + day() + '.json"' });
  res.send(JSON.stringify({ logs: await allVouchers(), departments: (await allDepartments()).map(deptApi), st: await getSettings() }, null, 1));
}));
app.post('/api/import', auth, adminOnly, ah(async (req, res) => {
  const input = Array.isArray((req.body || {}).logs) ? req.body.logs : [];
  const key = pv => { const p = L.parsePV(pv); return p ? p.year + '-' + p.month + '-' + p.seq : pv.toLowerCase(); };
  const cm = await catMap();
  const have = new Set((await allVouchers()).map(v => key(v.pv)));
  const depts = new Map((await allDepartments()).map(d => [d.name_lower, d]));
  const reqs = new Map((await allRequesters()).map(r => [r.name_lower, r]));
  const ensureDept = async n => {
    n = cleanName(n).slice(0, 60) || 'Unassigned';
    if (!depts.has(n.toLowerCase())) {
      const { data, error } = await db.from('departments').insert({ name: n, name_lower: n.toLowerCase(), active: true }).select().single();
      if (error) throw error; depts.set(n.toLowerCase(), data);
    }
    return depts.get(n.toLowerCase());
  };
  const ensureReq = async (n, dn) => {
    n = cleanName(n).slice(0, 100) || '-';
    if (!reqs.has(n.toLowerCase())) {
      const d = await ensureDept(dn);
      const { data, error } = await db.from('requesters').insert({ name: n, name_lower: n.toLowerCase(), department_id: d.id, active: true }).select().single();
      if (error) throw error; reqs.set(n.toLowerCase(), data);
    }
    return reqs.get(n.toLowerCase());
  };
  const rows = [], lineSets = new Map(); let skipped = 0;
  for (const r of input) {
    const pv = String((r && r.pv) || '').trim(), date = String((r && r.date) || '');
    let ls = Array.isArray(r && r.lines) && r.lines.length ? r.lines.map(l => ({ category: canon(cm, l && l.category), cents: Number(l && l.cents) })) : [{ category: canon(cm, r && r.category), cents: Number(r && r.cents) }];
    ls = ls.slice(0, MAX_LINES);
    if (!pv || !/^\d{4}-\d{2}-\d{2}$/.test(date) || ls.some(l => !Number.isInteger(l.cents) || l.cents <= 0) || have.has(key(pv))) { skipped++; continue; }
    have.add(key(pv));
    const cents = ls.reduce((a, l) => a + l.cents, 0), rq = await ensureReq(r.requester, r.department);
    ls.forEach(l => { if (!cm.has(l.category.toLowerCase())) cm.set(l.category.toLowerCase(), l.category); });
    const row = { pv_no: pv, voucher_date: date, amount_cents: cents, amount_words: L.amtWords(cents), purpose: String(r.purpose || '').slice(0, 1000) || '-', requester: rq.name, requester_id: rq.id, department_id: rq.department_id, category: ls.length === 1 ? ls[0].category : 'Multiple', status: r.status === 'void' ? 'void' : 'active' };
    if (row.status === 'void') { row.void_reason = String(r.voidReason || 'Restored from backup').slice(0, 500); row.voided_by = String(r.voidedBy || '').slice(0, 100) || null; if (r.voidedAt && !isNaN(Date.parse(r.voidedAt))) row.voided_at = new Date(r.voidedAt).toISOString(); }
    if (r.createdAt && !isNaN(Date.parse(r.createdAt))) row.created_at = new Date(r.createdAt).toISOString();
    rows.push(row); lineSets.set(pv, ls);
  }
  for (let i = 0; i < rows.length; i += 200) {
    const part = rows.slice(i, i + 200);
    const { data, error } = await db.from('vouchers').insert(part).select();
    if (error) throw error;
    const lr = [];
    for (const v of data) (lineSets.get(v.pv_no) || []).forEach((l, n) => lr.push({ voucher_id: v.id, category: l.category, amount_cents: l.cents, sort: n }));
    if (lr.length) { const e2 = await db.from('voucher_lines').insert(lr); if (e2.error) throw e2.error; }
  }
  res.json({ imported: rows.length, skipped });
}));

/* ---------- user management (admin only) ---------- */
const NAME_OK = /^[A-Za-z0-9._@-]{3,40}$/;
app.get('/api/users', auth, adminOnly, ah(async (req, res) => {
  const { data, error } = await db.from('app_users').select('*').order('created_at', { ascending: true });
  if (error) throw error;
  const dm = new Map((await allDepartments()).map(d => [d.id, d.name]));
  res.json(data.map(u => ({ id: u.id, username: u.username, departmentId: u.department_id || '', department: dm.get(u.department_id) || '', createdAt: u.created_at })));
}));
app.post('/api/users', auth, adminOnly, ah(async (req, res) => {
  const username = String((req.body || {}).username || '').trim(), password = String((req.body || {}).password || '');
  if (!NAME_OK.test(username)) return res.status(400).json({ error: 'Username: 3-40 letters, numbers, . _ - or @ (no spaces).' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  if (normName(username) === normName(ADMIN_USER)) return res.status(409).json({ error: 'That username is reserved.' });
  const departmentId = (req.body || {}).departmentId;
  if (!await deptOk(departmentId)) return res.status(400).json({ error: 'Choose a department for this user.' });
  const { data, error } = await db.from('app_users').insert({ username, username_lower: normName(username), pass_hash: hashPw(password), department_id: departmentId }).select().single();
  if (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'That username already exists.' });
    throw error;
  }
  res.status(201).json({ id: data.id, username: data.username, createdAt: data.created_at });
}));
app.post('/api/users/:id/password', auth, adminOnly, ah(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const password = String((req.body || {}).password || '');
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  const { error } = await db.from('app_users').update({ pass_hash: hashPw(password) }).eq('id', req.params.id);
  if (error) throw error;
  res.json({ ok: true });
}));
app.patch('/api/users/:id', auth, adminOnly, ah(async (req, res) => {
  const departmentId = (req.body || {}).departmentId;
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  if (!await deptOk(departmentId)) return res.status(400).json({ error: 'Choose an active department.' });
  const { error } = await db.from('app_users').update({ department_id: departmentId }).eq('id', req.params.id);
  if (error) throw error;
  res.json({ ok: true });
}));
app.delete('/api/users/:id', auth, adminOnly, ah(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const { error } = await db.from('app_users').delete().eq('id', req.params.id);
  if (error) throw error;
  res.json({ ok: true });
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => res.status(400).json({ error: 'Bad request.' }));

app.listen(process.env.PORT || 3000, () => console.log('Payment voucher app running on port ' + (process.env.PORT || 3000)));
