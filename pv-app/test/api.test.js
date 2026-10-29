// End-to-end API test against an in-memory fake database (no network needed).
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const makeFake = require('./fake-supabase');

const fake = makeFake();
const orig = Module._load;
Module._load = function (r, ...a) { return r === '@supabase/supabase-js' ? { createClient: () => fake.client } : orig.call(this, r, ...a); };
Object.assign(process.env, { SUPABASE_URL: 'x', SUPABASE_SERVICE_ROLE_KEY: 'x', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'pw123', JWT_SECRET: 's3cret', PORT: '3998', APP_TIMEZONE: 'Asia/Manila' });
require('../server.js');

const B = 'http://localhost:3998';
let cookie = '';
const call = async (m, p, body) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const ct = r.headers.get('content-type') || '';
  return { s: r.status, b: ct.includes('json') ? await r.json() : await r.text() };
};
const make = (o) => call('POST', '/api/vouchers', Object.assign({ purpose: 'p', requester: 'Ben Ruiz', amount: '100' }, o));
const pvs = (r) => r.b.map(v => v.pv);

test.after(() => setTimeout(() => process.exit(0), 50));

test('needs login', async () => {
  assert.equal((await call('GET', '/api/vouchers')).s, 401);
  assert.equal((await call('POST', '/api/login', { username: 'admin', password: 'pw123' })).s, 200);
});

test('numbering follows the voucher month, including backdated ones', async () => {
  assert.equal((await make({ date: '2026-10-16' })).b.pv, '10-2026-021');
  assert.equal((await make({ date: '2026-10-17', requester: 'caroline imperial ' })).b.pv, '10-2026-022');
  assert.equal((await make({ date: '2026-09-30', requester: 'Ann Lee' })).b.pv, '09-2026-001'); // backdated: own month
  assert.equal((await make({ date: '2026-09-30' })).b.pv, '09-2026-002');
  assert.equal((await make({ date: '2027-01-05', amount: '2,700.50' })).b.pv, '01-2027-001');
  assert.equal((await call('GET', '/api/next-pv?date=2026-10-30')).b.pv, '10-2026-023');
});

test('duplicate manual PV (even zero-padded differently) is refused', async () => {
  assert.equal((await make({ pv: '10-2026-021' })).s, 409);
  assert.equal((await make({ pv: '10-2026-21' })).s, 409);
});

test('default order is chronological by PV, newest year last', async () => {
  const r = await call('GET', '/api/vouchers');
  assert.deepEqual(pvs(r), ['09-2026-001', '09-2026-002', '10-2026-021', '10-2026-022', '01-2027-001']);
  const d = await call('GET', '/api/vouchers?sort=pv&dir=desc');
  assert.deepEqual(pvs(d), ['01-2027-001', '10-2026-022', '10-2026-021', '09-2026-002', '09-2026-001']);
});

test('sort by date requested', async () => {
  const r = await call('GET', '/api/vouchers?sort=date&dir=asc');
  assert.deepEqual(r.b.map(v => v.date), ['2026-09-30', '2026-09-30', '2026-10-16', '2026-10-17', '2027-01-05']);
  assert.deepEqual(pvs(r).slice(0, 2), ['09-2026-001', '09-2026-002']); // ties broken by PV
});

test('sort by requester (case-insensitive) with PV tie-break', async () => {
  const r = await call('GET', '/api/vouchers?sort=requester&dir=asc');
  assert.deepEqual(r.b.map(v => v.requester.trim().toLowerCase()), ['ann lee', 'ben ruiz', 'ben ruiz', 'ben ruiz', 'caroline imperial']);
  assert.deepEqual(pvs(r), ['09-2026-001', '09-2026-002', '10-2026-021', '01-2027-001', '10-2026-022']);
});

test('filter by requester and by date range', async () => {
  assert.equal((await call('GET', '/api/vouchers?requester=BEN%20ruiz')).b.length, 3);
  assert.deepEqual(pvs(await call('GET', '/api/vouchers?from=2026-10-01&to=2026-10-31')), ['10-2026-021', '10-2026-022']);
  assert.deepEqual(pvs(await call('GET', '/api/vouchers?sort=bogus&dir=sideways')).length, 5); // bad params fall back safely
});

test('CSV export follows the filter; import skips already-filed numbers', async () => {
  const csv = await call('GET', '/api/export.csv?requester=ann%20lee');
  assert.equal(csv.b.split('\r\n').length, 2); // header + 1 row
  const bk = await call('GET', '/api/backup.json');
  assert.equal(bk.b.logs.length, 5);
  const imp = await call('POST', '/api/import', { logs: [{ pv: '10-2026-21', cents: 500, date: '2026-10-16', purpose: 'x', requester: 'y' }, { pv: '11-2026-001', cents: 500, date: '2026-11-02', purpose: 'x', requester: 'y' }] });
  assert.deepEqual(imp.b, { imported: 1, skipped: 1 });
});

/* ---------- offline sync ---------- */
const sid = () => require('crypto').randomUUID();
const item = (o) => Object.assign({ id: sid(), pv: '11-2026-005', date: '2026-11-03', amount: '1,200.00', purpose: 'made offline', requester: 'Ben Ruiz', createdAt: '2026-10-20T02:00:00.000Z' }, o);

test('sync stores an offline voucher with its own id and creation time', async () => {
  const it = item();
  const r = await call('POST', '/api/sync', { items: [it] });
  assert.equal(r.s, 200);
  assert.equal(r.b.results[0].status, 'ok');
  assert.equal(r.b.results[0].voucher.id, it.id);
  assert.equal(r.b.results[0].voucher.createdAt, it.createdAt);
  assert.equal(r.b.results[0].voucher.cents, 120000);
  assert.equal(r.b.results[0].voucher.words, 'One Thousand Two Hundred Pesos Only');
});

test('sync is idempotent: a retry after a dropped connection does not duplicate', async () => {
  const it = item({ pv: '11-2026-006' });
  assert.equal((await call('POST', '/api/sync', { items: [it] })).b.results[0].status, 'ok');
  const before = (await call('GET', '/api/vouchers')).b.length;
  const again = await call('POST', '/api/sync', { items: [it] });
  assert.equal(again.b.results[0].status, 'ok');
  assert.equal((await call('GET', '/api/vouchers')).b.length, before);
});

test('sync reports a taken PV No. as a conflict and changes nothing', async () => {
  const before = (await call('GET', '/api/vouchers')).b.length;
  const r = await call('POST', '/api/sync', { items: [item({ pv: '11-2026-5', requester: 'Someone Else' })] }); // same number as 11-2026-005
  assert.equal(r.b.results[0].status, 'conflict');
  assert.equal(r.b.results[0].existing.pv, '11-2026-005');
  assert.equal((await call('GET', '/api/vouchers')).b.length, before);
});

test('a conflicting voucher can be re-sent with a new number', async () => {
  const it = item({ pv: '11-2026-005', requester: 'Someone Else' });
  assert.equal((await call('POST', '/api/sync', { items: [it] })).b.results[0].status, 'conflict');
  it.pv = '11-2026-007';
  assert.equal((await call('POST', '/api/sync', { items: [it] })).b.results[0].status, 'ok');
});

test('sync handles a mixed batch and rejects bad items without failing the rest', async () => {
  const good = item({ pv: '11-2026-008' });
  const r = await call('POST', '/api/sync', { items: [{ id: 'nope' }, item({ pv: '11-2026-009', amount: '0' }), good, null] });
  assert.deepEqual(r.b.results.map(x => x.status), ['invalid', 'invalid', 'ok', 'invalid']);
});

test('sync ignores a creation time in the future and requires login', async () => {
  const r = await call('POST', '/api/sync', { items: [item({ pv: '11-2026-010', createdAt: '2999-01-01T00:00:00Z' })] });
  assert.ok(Date.parse(r.b.results[0].voucher.createdAt) < Date.now() + 60000);
  const saved = cookie; cookie = '';
  assert.equal((await call('POST', '/api/sync', { items: [item()] })).s, 401);
  cookie = saved;
});

test('app shell files are served with the right caching headers', async () => {
  for (const f of ['/sw.js', '/manifest.json']) {
    const r = await fetch(B + f);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-cache');
  }
  assert.equal((await fetch(B + '/vendor/jspdf.umd.min.js')).status, 200);
  assert.equal((await fetch(B + '/vendor/html2canvas.min.js')).status, 200);
});

/* ---------- cancelled vouchers ---------- */
const cx = (id, body) => call('POST', '/api/vouchers/' + id + '/cancel', body);

test('cancel needs a reason and a real voucher', async () => {
  const v = (await make({ date: '2026-12-01', requester: 'Cancel Tester' })).b;
  assert.equal(v.cancelledAt, null);
  assert.equal((await cx(v.id, {})).s, 400);
  assert.equal((await cx(v.id, { reason: '  ' })).s, 400);
  assert.equal((await cx(v.id, { reason: 'ab' })).s, 400);
  assert.equal((await cx('not-a-uuid', { reason: 'wrong amount' })).s, 400);
  assert.equal((await cx(sid(), { reason: 'wrong amount' })).s, 404);
  assert.equal(pvOf((await call('GET', '/api/vouchers')).b, v.id).cancelledAt, null); // nothing changed
});

test('cancelling keeps the voucher, stores date and reason, and never frees its number', async () => {
  const v = (await make({ date: '2026-12-02', requester: 'Cancel Tester' })).b;
  const r = await cx(v.id, { reason: '  Wrong amount entered  ' });
  assert.equal(r.s, 200);
  assert.equal(r.b.pv, v.pv);
  assert.equal(r.b.cancelReason, 'Wrong amount entered');
  assert.ok(Date.now() - Date.parse(r.b.cancelledAt) < 5000);
  const list = (await call('GET', '/api/vouchers')).b;
  assert.ok(list.some(x => x.id === v.id && x.cancelledAt));                       // still in the log
  const next = (await make({ date: '2026-12-02', requester: 'Cancel Tester' })).b; // number is not reused
  assert.notEqual(next.pv, v.pv);
  assert.equal(Number(next.pv.split('-')[2]), Number(v.pv.split('-')[2]) + 1);
});

test('cancelling twice keeps the original date and reason (idempotent)', async () => {
  const v = (await make({ date: '2026-12-03' })).b;
  const first = (await cx(v.id, { reason: 'Duplicate request', cancelledAt: '2026-10-20T01:00:00.000Z' })).b;
  assert.equal(first.cancelledAt, '2026-10-20T01:00:00.000Z');
  const second = await cx(v.id, { reason: 'Something else entirely' });
  assert.equal(second.s, 200);
  assert.equal(second.b.cancelReason, 'Duplicate request');
  assert.equal(second.b.cancelledAt, first.cancelledAt);
});

test('status filter, date-cancelled sort and CSV report include reasons', async () => {
  const all = (await call('GET', '/api/vouchers')).b;
  const cancelled = (await call('GET', '/api/vouchers?status=cancelled')).b;
  const active = (await call('GET', '/api/vouchers?status=active')).b;
  assert.ok(cancelled.length >= 2 && cancelled.every(v => v.cancelledAt));
  assert.ok(active.every(v => !v.cancelledAt));
  assert.equal(cancelled.length + active.length, all.length);
  const bySort = (await call('GET', '/api/vouchers?status=cancelled&sort=cancelled&dir=asc')).b;
  const times = bySort.map(v => v.cancelledAt);
  assert.deepEqual(times, [...times].sort());
  const csv = (await call('GET', '/api/export.csv?status=cancelled')).b.split('\r\n');
  assert.ok(csv[0].endsWith('"Status","Cancelled on","Cancel reason"'));
  assert.equal(csv.length, cancelled.length + 1);
  assert.ok(csv.slice(1).every(l => l.includes('"Cancelled"')));
  assert.ok(csv.some(l => l.includes('Duplicate request')));
});

test('a voucher cancelled offline arrives cancelled through sync, and import keeps cancellations', async () => {
  const it = item({ pv: '12-2026-050', date: '2026-12-05', cancelReason: 'Requester changed mind', cancelledAt: '2026-10-21T03:00:00.000Z' });
  const r = (await call('POST', '/api/sync', { items: [it] })).b.results[0];
  assert.equal(r.status, 'ok');
  assert.equal(r.voucher.cancelReason, 'Requester changed mind');
  assert.equal(r.voucher.cancelledAt, '2026-10-21T03:00:00.000Z');
  const imp = await call('POST', '/api/import', { logs: [{ pv: '12-2026-051', cents: 700, date: '2026-12-06', purpose: 'x', requester: 'y', cancelledAt: '2026-10-22T00:00:00.000Z', cancelReason: 'Imported cancel' }] });
  assert.equal(imp.b.imported, 1);
  const got = (await call('GET', '/api/vouchers?status=cancelled')).b.find(v => v.pv === '12-2026-051');
  assert.equal(got.cancelReason, 'Imported cancel');
});

test('cancel requires login', async () => {
  const saved = cookie; cookie = '';
  assert.equal((await cx(sid(), { reason: 'no session' })).s, 401);
  cookie = saved;
});
function pvOf(list, id) { return list.find(v => v.id === id); }
