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

app.post('/api/login', loginLimiter, (req, res) => {
  const { username, password } = req.body || {};
  const okU = same(username, ADMIN_USER), okP = same(password, ADMIN_PASSWORD);
  if (!(okU && okP)) return res.status(401).json({ error: 'Wrong username or password.' });
  const token = jwt.sign({ u: ADMIN_USER }, JWT_SECRET, { expiresIn: '7d' });
  res.cookie('pv_session', token, { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 7 * 864e5 });
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { res.clearCookie('pv_session'); res.json({ ok: true }); });
function auth(req, res, next) {
  try { jwt.verify(req.cookies.pv_session, JWT_SECRET); next(); }
  catch (e) { res.status(401).json({ error: 'Not signed in.' }); }
}
app.get('/api/me', auth, (req, res) => res.json({ ok: true }));

/* ---------- data helpers ---------- */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toApi = r => ({ id: r.id, pv: r.pv_no, date: r.voucher_date, cents: Number(r.amount_cents), words: r.amount_words, purpose: r.purpose || '', requester: r.requester || '', createdAt: r.created_at, cancelledAt: r.cancelled_at || null, cancelReason: r.cancel_reason || '' });
const ah = fn => (req, res) => fn(req, res).catch(e => { console.error(e); res.status(500).json({ error: 'Database error. Check the server logs.' }); });

async function getSettings() {
  const { data, error } = await db.from('settings').select('*').eq('id', 1).maybeSingle();
  if (error) throw error;
  return { seed: (data && data.seed) || '', reset: !data || data.reset_monthly !== false };
}
// Highest PV sequence number, optionally narrowed by a filter (e.g. one month)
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
  amount: ['amount_cents', ...PVCOLS],
  cancelled: ['cancelled_at', ...PVCOLS]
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
    status: q.status === 'cancelled' || q.status === 'active' ? q.status : ''
  };
}
async function allVouchers(params) { // Supabase returns max 1000 rows per request, so page through
  const p = listParams(params), out = [];
  for (let start = 0; ; start += 1000) {
    let q = db.from('vouchers').select('*');
    if (p.requester) q = q.eq('requester_norm', p.requester);
    if (p.from) q = q.gte('voucher_date', p.from);
    if (p.to) q = q.lte('voucher_date', p.to);
    if (p.status === 'cancelled') q = q.not('cancelled_at', 'is', null);
    if (p.status === 'active') q = q.is('cancelled_at', null);
    for (const c of SORTS[p.sort]) q = q.order(c, { ascending: p.asc, nullsFirst: false });
    q = q.order('created_at', { ascending: p.asc }).order('id', { ascending: p.asc });
    const { data, error } = await q.range(start, start + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out.map(toApi);
}

const cleanCat = v => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 80);
async function catMap() { // lowercase -> first-used spelling
  const m = new Map();
  for (const v of await allVouchers()) { const c = cleanCat(v.category); if (c && !m.has(c.toLowerCase())) m.set(c.toLowerCase(), c); }
  return m;
}
const canon = (m, v) => { const c = cleanCat(v) || 'Uncategorized'; return m.get(c.toLowerCase()) || c; };

/* ---------- API ---------- */
app.get('/api/vouchers', auth, ah(async (req, res) => res.json(await allVouchers(req.query))));

app.get('/api/next-pv', auth, ah(async (req, res) => {
  const date = isDay(String(req.query.date || '')) ? String(req.query.date) : L.today(TZ);
  res.json({ pv: await nextNumber(date, await getSettings()) });
}));

app.post('/api/vouchers', auth, ah(async (req, res) => {
  const b = req.body || {};
  const purpose = String(b.purpose || '').trim().slice(0, 1000);
  const requester = String(b.requester || '').trim().slice(0, 200);
  const cents = L.parseCents(b.amount);
  const date = b.date ? String(b.date) : L.today(TZ);
  const manual = String(b.pv || '').trim().slice(0, 40);
  const category = canon(await catMap(), b.category);
  if (!purpose || !requester) return res.status(400).json({ error: 'Purpose and requester are required.' });
  if (!Number.isFinite(cents)) return res.status(400).json({ error: 'Enter a valid amount greater than zero.' });
  if (!isDay(date)) return res.status(400).json({ error: 'Invalid date.' });

  const s = await getSettings();
  for (let i = 0; i < 6; i++) { // retry if two requests grab the same number
    const pv = manual || await nextNumber(date, s);
    const { data, error } = await db.from('vouchers')
      .insert({ pv_no: pv, voucher_date: date, amount_cents: cents, amount_words: L.amtWords(cents), purpose, requester, category })
      .select().single();
    if (!error) return res.status(201).json(toApi(data));
    if (error.code === '23505') {
      if (manual) return res.status(409).json({ error: 'PV No. ' + pv + ' already exists.' });
      continue;
    }
    throw error;
  }
  res.status(409).json({ error: 'Could not assign a PV number. Please try again.' });
}));

// Offline sync: the browser queues vouchers it created without a connection and sends them here.
// Each item carries its own id, so a retry after a dropped connection never creates a duplicate.
// A PV No. that is already taken is reported back as a conflict; nothing is renumbered or overwritten.
async function findByPV(pv) {
  const p = L.parsePV(pv);
  let q = db.from('vouchers').select('*');
  q = p ? q.eq('pv_year', p.year).eq('pv_month', p.month).eq('pv_seq', p.seq) : q.eq('pv_no', pv);
  const { data, error } = await q.limit(1);
  if (error) throw error;
  return data && data[0] ? data[0] : null;
}
async function findById(id) {
  const { data, error } = await db.from('vouchers').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data || null;
}
app.post('/api/sync', auth, ah(async (req, res) => {
  const items = Array.isArray((req.body || {}).items) ? req.body.items.slice(0, 200) : [];
  const results = [];
  for (const item of items) {
    const b = item || {};
    const id = String(b.id || '');
    const pv = String(b.pv || '').trim().slice(0, 40);
    const purpose = String(b.purpose || '').trim().slice(0, 1000);
    const requester = String(b.requester || '').trim().slice(0, 200);
    const cents = L.parseCents(b.amount);
    const date = String(b.date || '');
    if (!UUID.test(id)) { results.push({ id, status: 'invalid', error: 'Bad id.' }); continue; }
    if (!pv || !purpose || !requester || !Number.isFinite(cents) || !isDay(date)) { results.push({ id, status: 'invalid', error: 'Missing or invalid details.' }); continue; }

    const already = await findById(id);                       // retry of something we already stored
    if (already) { results.push({ id, status: 'ok', voucher: toApi(already) }); continue; }

    const row = { id, pv_no: pv, voucher_date: date, amount_cents: cents, amount_words: L.amtWords(cents), purpose, requester };
    const made = Date.parse(b.createdAt);                     // keep the real creation time, but never a future one
    if (!isNaN(made) && made <= Date.now() + 5 * 60 * 1000) row.created_at = new Date(made).toISOString();

    const why = String(b.cancelReason || '').trim().slice(0, 500);       // voucher was cancelled before it ever reached the server
    if (why.length >= 3) { const cx = Date.parse(b.cancelledAt); row.cancel_reason = why; row.cancelled_at = (!isNaN(cx) && cx <= Date.now() + 5 * 60 * 1000 ? new Date(cx) : new Date()).toISOString(); }
    const { data, error } = await db.from('vouchers').insert(row).select().single();
    if (!error) { results.push({ id, status: 'ok', voucher: toApi(data) }); continue; }
    if (error.code === '23505') {
      const again = await findById(id);                       // two syncs raced on the same id
      if (again) { results.push({ id, status: 'ok', voucher: toApi(again) }); continue; }
      const holder = await findByPV(pv);
      results.push({ id, status: 'conflict', existing: holder ? toApi(holder) : null });
      continue;
    }
    throw error;
  }
  res.json({ results });
}));

// Cancel a voucher: it stays in the log (its PV No. is never reused) and records when and why.
// Idempotent, so an offline cancellation that is sent twice is harmless. There is no "un-cancel".
app.post('/api/vouchers/:id/cancel', auth, ah(async (req, res) => {
  const id = req.params.id;
  if (!UUID.test(id)) return res.status(400).json({ error: 'Bad id.' });
  const b = req.body || {};
  const reason = String(b.reason || '').trim().slice(0, 500);
  if (reason.length < 3) return res.status(400).json({ error: 'Please enter the reason for cancelling.' });
  const row = await findById(id);
  if (!row) return res.status(404).json({ error: 'Voucher not found.' });
  if (row.cancelled_at) return res.json(toApi(row));                    // already cancelled: keep the original date and reason
  const t = Date.parse(b.cancelledAt);
  const when = (!isNaN(t) && t <= Date.now() + 5 * 60 * 1000 ? new Date(t) : new Date()).toISOString();
  const { data, error } = await db.from('vouchers').update({ cancelled_at: when, cancel_reason: reason }).eq('id', id).is('cancelled_at', null).select().maybeSingle();
  if (error) throw error;
  res.json(toApi(data || await findById(id)));                          // null data = someone else cancelled it first
}));

app.delete('/api/vouchers/:id', auth, ah(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  const { error } = await db.from('vouchers').delete().eq('id', req.params.id);
  if (error) throw error;
  res.json({ ok: true });
}));

app.get('/api/settings', auth, ah(async (req, res) => res.json(await getSettings())));
app.put('/api/settings', auth, ah(async (req, res) => {
  const seed = String((req.body || {}).seed || '').trim().slice(0, 40);
  const reset = (req.body || {}).reset !== false;
  const { error } = await db.from('settings').upsert({ id: 1, seed, reset_monthly: reset });
  if (error) throw error;
  res.json({ seed, reset });
}));

const day = () => L.today(TZ);
app.get('/api/export.csv', auth, ah(async (req, res) => {
  const q = v => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  const rows = [['PV No.', 'Date', 'Requested by', 'Purpose', 'Amount', 'Amount in Words', 'Generated at', 'Status', 'Cancelled on', 'Cancel reason']]
    .concat((await allVouchers(req.query)).map(v => [v.pv, v.date, v.requester, v.purpose, (v.cents / 100).toFixed(2), v.words, v.createdAt, v.cancelledAt ? 'Cancelled' : 'Active', v.cancelledAt || '', v.cancelReason]));
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="PV-log-' + day() + '.csv"' });
  res.send('\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n'));
}));
app.get('/api/backup.json', auth, ah(async (req, res) => {
  res.set({ 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="PV-backup-' + day() + '.json"' });
  res.send(JSON.stringify({ logs: await allVouchers(), st: await getSettings() }, null, 1));
}));
app.post('/api/import', auth, ah(async (req, res) => {
  const input = Array.isArray((req.body || {}).logs) ? req.body.logs : [];
  const key = pv => { const p = L.parsePV(pv); return p ? p.year + '-' + p.month + '-' + p.seq : pv.toLowerCase(); };
  const cm = await catMap();
  const have = new Set((await allVouchers()).map(v => key(v.pv)));
  const rows = []; let skipped = 0;
  for (const r of input) {
    const pv = String((r && r.pv) || '').trim(), cents = Number(r && r.cents);
    const date = String((r && r.date) || '');
    if (!pv || !Number.isInteger(cents) || cents <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || have.has(key(pv))) { skipped++; continue; }
    have.add(key(pv));
    const row = { pv_no: pv, voucher_date: date, amount_cents: cents, amount_words: L.amtWords(cents), purpose: String(r.purpose || '').slice(0, 1000) || '-', requester: String(r.requester || '').slice(0, 200) || '-', category: canon(cm, r.category) };
    if (!cm.has(row.category.toLowerCase())) cm.set(row.category.toLowerCase(), row.category);
    if (r.createdAt && !isNaN(Date.parse(r.createdAt))) row.created_at = new Date(r.createdAt).toISOString();
    const why = String(r.cancelReason || '').trim().slice(0, 500);
    if (r.cancelledAt && !isNaN(Date.parse(r.cancelledAt)) && why.length >= 3) { row.cancelled_at = new Date(r.cancelledAt).toISOString(); row.cancel_reason = why; }
    rows.push(row);
  }
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await db.from('vouchers').insert(rows.slice(i, i + 200));
    if (error) throw error;
  }
  res.json({ imported: rows.length, skipped });
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, file) => { if (/[\\/](sw\.js|manifest\.json)$/.test(file)) res.set('Cache-Control', 'no-cache'); }
}));
app.use((err, req, res, next) => res.status(400).json({ error: 'Bad request.' }));

app.listen(process.env.PORT || 3000, () => console.log('Payment voucher app running on port ' + (process.env.PORT || 3000)));
