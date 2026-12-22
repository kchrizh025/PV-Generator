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
  const d = (await call('POST', '/api/departments', { name: 'Operations' })).b;
  for (const n of ['Ben Ruiz', 'Caroline Imperial', 'Ann Lee']) assert.equal((await call('POST', '/api/requesters', { name: n, departmentId: d.id })).s, 201);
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

test('categories: case-insensitive reuse, edit one, bulk edit', async () => {
  const a = (await make({ category: 'Supplies' })).b, b = (await make({ category: '  supplies ' })).b, c = (await make({})).b;
  assert.equal(a.category, 'Supplies'); assert.equal(b.category, 'Supplies'); assert.equal(c.category, 'Uncategorized');
  const p = await call('PATCH', '/api/vouchers/' + c.id, { category: 'SUPPLIES' });
  assert.equal(p.b.category, 'Supplies');
  assert.equal((await call('PATCH', '/api/vouchers/' + c.id, { category: ' ' })).s, 400);
  const d = (await make({})).b, e = (await make({})).b;
  const bulk = await call('POST', '/api/vouchers-category', { ids: [d.id, e.id], category: 'Utilities' });
  assert.equal(bulk.b.updated, 2);
  const all = (await call('GET', '/api/vouchers')).b;
  assert.equal(all.filter(v => v.category === 'Utilities').length, 2);
  assert.equal((await call('POST', '/api/vouchers-category', { ids: [], category: 'x' })).s, 400);
});

test('admin adds users; users can create vouchers but nothing else', async () => {
  const adminCookie = cookie;
  assert.equal((await call('GET', '/api/me')).b.role, 'admin');
  assert.equal((await call('POST', '/api/users', { username: 'ab', password: 'longenough1' })).s, 400);
  assert.equal((await call('POST', '/api/users', { username: 'maria', password: 'short' })).s, 400);
  assert.equal((await call('POST', '/api/users', { username: 'ADMIN', password: 'longenough1' })).s, 409);
  const u = await call('POST', '/api/users', { username: 'Maria', password: 'longenough1', departmentId: fake.tables.departments[0].id });
  assert.equal(u.s, 201);
  assert.equal((await call('POST', '/api/users', { username: 'maria', password: 'longenough1', departmentId: fake.tables.departments[0].id })).s, 409);
  assert.equal((await call('GET', '/api/users')).b.length, 1);
  assert.ok(!JSON.stringify(fake.tables.app_users).includes('longenough1')); // stored hashed

  cookie = '';
  assert.equal((await call('POST', '/api/login', { username: 'maria', password: 'wrong-pass' })).s, 401);
  assert.equal((await call('POST', '/api/login', { username: 'MARIA', password: 'longenough1' })).s, 200);
  assert.equal((await call('GET', '/api/me')).b.role, 'user');
  assert.equal((await make({})).s, 201);
  assert.equal((await call('GET', '/api/vouchers')).s, 200);
  assert.equal((await call('GET', '/api/next-pv')).s, 200);
  const v = (await call('GET', '/api/vouchers')).b[0];
  for (const [m, p, b] of [['GET', '/api/users'], ['POST', '/api/users', { username: 'evil', password: 'longenough1' }],
    ['POST', '/api/vouchers/' + v.id + '/void', { reason: 'not allowed' }], ['POST', '/api/departments', { name: 'X Dept' }], ['POST', '/api/requesters', { name: 'Someone', departmentId: v.departmentId }], ['PATCH', '/api/vouchers/' + v.id, { category: 'x' }],
    ['PUT', '/api/settings', { seed: '1-2026-1' }], ['GET', '/api/export.csv'], ['GET', '/api/backup.json'],
    ['POST', '/api/import', { logs: [] }], ['POST', '/api/vouchers-category', { ids: [v.id], category: 'x' }],
    ['DELETE', '/api/users/' + u.b.id]]) assert.equal((await call(m, p, b)).s, 403, m + ' ' + p);

  cookie = adminCookie; // removing a user signs them out at once
  const userCookie = (await (async () => { cookie = ''; await call('POST', '/api/login', { username: 'maria', password: 'longenough1' }); return cookie; })());
  cookie = adminCookie;
  assert.equal((await call('POST', '/api/users/' + u.b.id + '/password', { password: 'newpassword9' })).s, 200);
  assert.equal((await call('DELETE', '/api/users/' + u.b.id)).s, 200);
  cookie = userCookie;
  assert.equal((await call('GET', '/api/vouchers')).s, 401);
  cookie = '';
  assert.equal((await call('POST', '/api/login', { username: 'maria', password: 'newpassword9' })).s, 401);
  cookie = adminCookie;
});

test('requesters and departments', async () => {
  const dep = (await call('GET', '/api/departments')).b.filter(d => d.name === 'Operations');
  assert.equal(dep.length, 1);
  assert.equal((await call('POST', '/api/departments', { name: 'operations' })).s, 409);
  const fin = (await call('POST', '/api/departments', { name: 'Finance' })).b;
  assert.equal((await make({ requester: 'Nobody Here' })).s, 400); // must be in the requester list
  const r = (await call('POST', '/api/requesters', { name: 'Zed Cruz', departmentId: fin.id })).b;
  assert.equal((await call('POST', '/api/requesters', { name: 'zed cruz', departmentId: fin.id })).s, 409);
  assert.equal((await call('POST', '/api/requesters', { name: 'No Dept', departmentId: 'bad' })).s, 400);
  const v = (await make({ requester: 'zed  CRUZ' })).b;
  assert.equal(v.department, 'Finance'); assert.equal(v.requester, 'Zed Cruz');
  assert.equal((await call('PATCH', '/api/departments/' + fin.id, { active: false })).s, 409); // has an active requester
  assert.equal((await call('PATCH', '/api/requesters/' + r.id, { departmentId: dep[0].id })).s, 200);
  const moved = (await call('GET', '/api/vouchers')).b.find(x => x.id === v.id);
  assert.equal(moved.department, 'Finance'); // old voucher keeps the department it was filed under
  assert.equal((await call('PATCH', '/api/requesters/' + r.id, { name: 'Zed C. Cruz' })).s, 200);
  assert.equal((await call('GET', '/api/vouchers')).b.find(x => x.id === v.id).requester, 'Zed C. Cruz');
  assert.equal((await call('PATCH', '/api/requesters/' + r.id, { active: false })).s, 200);
  assert.equal((await make({ requester: 'Zed C. Cruz' })).s, 400); // inactive
  assert.equal((await call('PATCH', '/api/departments/' + fin.id, { active: false })).s, 200);
});

test('split expenses are recorded per account', async () => {
  const r = await make({ lines: [{ category: 'Transportation', amount: '2,000' }, { category: 'Marketing Expense', amount: '3000.50' }], amount: undefined });
  assert.equal(r.s, 201);
  assert.equal(r.b.cents, 500050); assert.equal(r.b.lines.length, 2); assert.equal(r.b.category, 'Multiple');
  assert.equal(r.b.words, 'Five Thousand Pesos and Fifty Centavos Only');
  assert.equal((await make({ lines: [{ category: 'A', amount: '10' }, { category: '', amount: '5' }] })).s, 400);
  assert.equal((await make({ lines: [{ category: 'A', amount: '10' }, { category: 'B', amount: '0' }] })).s, 400);
  assert.equal((await make({ lines: Array(11).fill({ category: 'A', amount: '1' }) })).s, 400);
  const got = (await call('GET', '/api/vouchers')).b.find(v => v.id === r.b.id);
  assert.deepEqual(got.lines.map(l => [l.category, l.cents]), [['Transportation', 200000], ['Marketing Expense', 300050]]);
  // a split voucher's category is not editable as one value
  assert.equal((await call('PATCH', '/api/vouchers/' + r.b.id, { category: 'Other' })).s, 409);
  const csv = (await call('GET', '/api/export.csv')).b.split('\r\n').filter(x => x.includes(r.b.pv));
  assert.equal(csv.length, 2); // one CSV row per account
});

test('vouchers cannot be deleted, only voided with a reason', async () => {
  const v = (await make({ amount: '77' })).b;
  assert.equal((await call('DELETE', '/api/vouchers/' + v.id)).s, 404);
  assert.equal((await call('POST', '/api/vouchers/' + v.id + '/void', {})).s, 400);
  assert.equal((await call('POST', '/api/vouchers/' + v.id + '/void', { reason: '  no ' })).s, 400);
  assert.equal((await call('POST', '/api/vouchers/' + v.id + '/void', { reason: 'Duplicate request, wrong amount' })).s, 200);
  assert.equal((await call('POST', '/api/vouchers/' + v.id + '/void', { reason: 'again please' })).s, 409);
  const all = (await call('GET', '/api/vouchers')).b, g = all.find(x => x.id === v.id);
  assert.equal(g.status, 'void'); assert.equal(g.voidReason, 'Duplicate request, wrong amount'); assert.equal(g.voidedBy, 'admin'); assert.ok(g.voidedAt);
  assert.equal((await call('GET', '/api/vouchers?status=void')).b.every(x => x.status === 'void'), true);
  assert.ok((await call('GET', '/api/vouchers?status=active')).b.every(x => x.status === 'active'));
  assert.equal((await call('PATCH', '/api/vouchers/' + v.id, { category: 'Zzz' })).s, 409); // voided: locked
  // the number is not reused
  const nxt = (await make({ date: v.date })).b;
  assert.notEqual(nxt.pv, v.pv);
  // backup keeps voided vouchers, lines and reasons
  const bk = (await call('GET', '/api/backup.json')).b;
  assert.ok(bk.logs.some(x => x.id === v.id && x.status === 'void'));
});

test('restore brings back lines, void status and departments', async () => {
  const bk = (await call('GET', '/api/backup.json')).b;
  const split = bk.logs.find(v => v.lines.length === 2), voided = bk.logs.find(v => v.status === 'void');
  const copy = x => Object.assign({}, x, { pv: x.pv.replace(/-(\d+)$/, (m, n) => '-9' + n) });
  const imp = await call('POST', '/api/import', { logs: [copy(split), copy(voided)] });
  assert.deepEqual(imp.b, { imported: 2, skipped: 0 });
  const all = (await call('GET', '/api/vouchers')).b;
  const a = all.find(v => v.pv === copy(split).pv), b = all.find(v => v.pv === copy(voided).pv);
  assert.equal(a.lines.length, 2); assert.equal(a.cents, split.cents);
  assert.equal(b.status, 'void'); assert.equal(b.voidReason, voided.voidReason);
});

let userCookie = '';
test('users see only their department and request voids for the admin to decide', async () => {
  cookie = ''; await call('POST', '/api/login', { username: 'admin', password: 'pw123' });
  const sales = (await call('POST', '/api/departments', { name: 'Sales Team' })).b;
  await call('POST', '/api/requesters', { name: 'Sally Cruz', departmentId: sales.id });
  assert.equal((await call('POST', '/api/users', { username: 'nodept', password: 'longenough1' })).s, 400);
  assert.equal((await call('POST', '/api/users', { username: 'sam', password: 'longenough1', departmentId: sales.id })).s, 201);
  const other = (await call('GET', '/api/vouchers')).b.find(v => v.departmentId !== sales.id);
  const admin = cookie;

  cookie = ''; await call('POST', '/api/login', { username: 'sam', password: 'longenough1' });
  const user = cookie; userCookie = cookie;
  assert.equal((await make({})).s, 403); // another department's requester
  const own = (await make({ requester: 'Sally Cruz' })).b;
  assert.deepEqual((await call('GET', '/api/vouchers?department=' + other.departmentId)).b.map(v => v.id), [own.id]);
  assert.deepEqual((await call('GET', '/api/requesters')).b.map(r => r.name), ['Sally Cruz']);
  assert.equal((await call('GET', '/api/departments')).b.length, 1);
  assert.equal((await call('POST', `/api/vouchers/${other.id}/void-request`, { reason: 'wrong amount' })).s, 404);
  assert.equal((await call('POST', `/api/vouchers/${own.id}/void-request`, { reason: 'wrong amount' })).s, 200);
  assert.equal((await call('POST', `/api/vouchers/${own.id}/void-request`, { reason: 'wrong amount' })).s, 409);
  assert.equal((await call('POST', `/api/vouchers/${own.id}/void-request/approve`)).s, 403);

  cookie = admin;
  assert.deepEqual((await call('GET', '/api/vouchers?status=pending')).b.map(v => v.id), [own.id]);
  assert.equal((await call('POST', `/api/vouchers/${own.id}/void-request/reject`, { note: 'keep it' })).s, 200);
  cookie = user;
  assert.equal((await call('GET', '/api/vouchers')).b[0].voidRequest.note, 'keep it');
  assert.equal((await call('POST', `/api/vouchers/${own.id}/void-request`, { reason: 'duplicate request' })).s, 200);
  cookie = admin;
  assert.equal((await call('POST', `/api/vouchers/${own.id}/void-request/approve`)).s, 200);
  const done = (await call('GET', '/api/vouchers')).b.find(v => v.id === own.id);
  assert.equal(done.status, 'void'); assert.equal(done.voidReason, 'duplicate request');
});

test('admin tags vouchers with a department; users cannot', async () => {
  cookie = ''; await call('POST', '/api/login', { username: 'admin', password: 'pw123' });
  const dep = (await call('POST', '/api/departments', { name: 'Marketing' })).b;
  const v = (await call('GET', '/api/vouchers')).b[0];
  assert.equal((await call('POST', '/api/vouchers-department', { ids: [v.id], departmentId: dep.id })).s, 200);
  assert.equal((await call('GET', '/api/vouchers')).b.find(x => x.id === v.id).department, 'Marketing');
  cookie = ''; await call('POST', '/api/login', { username: 'sam', password: 'longenough1' });
  assert.equal((await call('POST', '/api/vouchers-department', { ids: [v.id], departmentId: dep.id })).s, 403);
});

test('PV numbers stay one shared sequence across departments', async () => {
  const login = await call('POST', '/api/login', { username: 'admin', password: 'pw123' });
  assert.ok([200, 429].includes(login.s));
  const admin = cookie;
  cookie = userCookie;
  const shown = (await call('GET', '/api/next-pv')).b.pv;
  const made = (await make({ requester: 'Sally Cruz', pv: '01-2000-999' })).b;
  assert.equal(made.pv, shown); // a user cannot type their own number
  cookie = admin;
  const all = (await call('GET', '/api/vouchers')).b.map(v => v.pv);
  assert.equal(new Set(all).size, all.length);
});
