// Headless check of the offline flow (offline create, reconnect, PV No. clash, cold start offline).
// Run:  npm install --no-save jsdom fake-indexeddb  then  node dev/offline-e2e.js
const path = require('path'), fs = require('fs'), Module = require('module');
const APP = path.join(__dirname, '..');
const makeFake = require(APP + '/test/fake-supabase');
const fake = makeFake();
const orig = Module._load;
Module._load = function (r, ...a) { return r === '@supabase/supabase-js' ? { createClient: () => fake.client } : orig.call(this, r, ...a); };
Object.assign(process.env, { SUPABASE_URL: 'x', SUPABASE_SERVICE_ROLE_KEY: 'x', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'pw', JWT_SECRET: 's', PORT: '3997', APP_TIMEZONE: 'Asia/Manila' });
require(APP + '/server.js');
const { JSDOM } = require('jsdom');
const { indexedDB } = require('fake-indexeddb');
const B = 'http://localhost:3997';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
async function until(f, ms = 3000) { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(25); } return false; }

const net = { up: true }; let cookie = '';
const html = fs.readFileSync(APP + '/public/index.html', 'utf8').replace(/<script[^>]*src="[^"]*"[^>]*><\/script>/g, '');
const dom = new JSDOM(html, { url: B + '/', runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
w.indexedDB = indexedDB;
w.fetch = async (u, o = {}) => {
  if (!net.up) throw new TypeError('Failed to fetch');
  const r = await fetch(B + u.replace(B, ''), { method: o.method, body: o.body, headers: Object.assign({}, o.headers, { cookie }) });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return r;
};
const d = w.document, $ = s => d.querySelector(s);
w.eval(fs.readFileSync(APP + '/public/app.js', 'utf8'));
const type = (sel, v) => { const e = $(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
const select = (sel, v) => { const e = $(sel); e.value = v; e.dispatchEvent(new w.Event('change', { bubbles: true })); };
const click = sel => $(sel).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
const serverPVs = () => fake.tables.vouchers.map(v => v.pv_no).sort();
async function make(req, amt) {
  type('#f-amt', amt); type('#f-purpose', 'test ' + req); type('#f-req', req);
  await until(() => !$('#gen').disabled); click('#gen'); await sleep(250);
}
(async () => {
  // sign in
  ok(await until(() => !$('#login').classList.contains('hidden')), 'login screen shown when not signed in');
  type('#l-user', 'admin'); type('#l-pass', 'pw');
  $('#login-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  ok(await until(() => $('#login').classList.contains('hidden') && $('#gen-hint').textContent === ''), 'signed in and log loaded');

  // 1. online
  await make('Ben Ruiz', '1500');
  ok(await until(() => serverPVs().includes('10-2026-021')), 'online: voucher reached the server as 10-2026-021');
  ok($('#v-badge').textContent === 'Saved to log', 'online: badge says Saved to log');

  // 2. go offline, make two vouchers
  net.up = false;
  click('#v-new'); await make('Ben Ruiz', '200');
  ok($('#v-badge').textContent.startsWith('Saved on this device'), 'offline: voucher saved on device, badge says so');
  ok(/Offline/.test($('#net').textContent) && /1 saved/.test($('#net').textContent), 'offline: pill shows "' + $('#net').textContent + '"');
  ok(serverPVs().length === 1, 'offline: nothing reached the server yet');
  click('#v-new'); await make('Ann Lee', '300');
  ok(/2 saved/.test($('#net').textContent), 'offline: second voucher queued ("' + $('#net').textContent + '")');
  ok(d.querySelectorAll('#rows .tag').length === 2, 'offline: log rows are tagged "Not synced"');
  const nums = [...d.querySelectorAll('#rows tr td:first-child b')].map(b => b.textContent);
  ok(nums.includes('10-2026-022') && nums.includes('10-2026-023'), 'offline: numbers continue locally (' + nums.join(', ') + ')');
  click('#o-dir'); // sorting works with no server
  ok(d.querySelectorAll('#rows tr').length === 3, 'offline: sorting/filtering the log works locally');

  // 3. meanwhile the laptop creates 10-2026-022 on the server
  const saved = net.up; net.up = true;
  await w.fetch('/api/vouchers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ purpose: 'laptop one', requester: 'Carl', amount: '99', date: '2026-10-29' }) });
  net.up = false;
  ok(serverPVs().includes('10-2026-022'), 'laptop took 10-2026-022 while phone was offline');

  // 4. reconnect
  net.up = true; w.dispatchEvent(new w.Event('online'));
  ok(await until(() => /need/.test($('#net').textContent)), 'reconnect: pill says "' + $('#net').textContent + '"');
  ok(serverPVs().includes('10-2026-023'), 'reconnect: non-conflicting voucher (023) synced');
  ok(!$('#conf').classList.contains('hidden') && d.querySelectorAll('.cf').length === 1, 'reconnect: exactly one conflict card shown');
  ok(serverPVs().filter(p => p === '10-2026-022').length === 1, 'reconnect: server copy of 022 untouched');

  // 5. resolve the clash
  const suggested = $('.cf-pv').value; ok(suggested === '10-2026-024', 'suggested new number is ' + suggested);
  $('[data-a="renum"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok(await until(() => $('#conf').classList.contains('hidden')), 'conflict resolved and card hidden');
  ok(await until(() => serverPVs().includes('10-2026-024')), 'renumbered voucher synced as 024');
  ok(await until(() => $('#net').classList.contains('hidden')), 'pill hidden once everything is synced');
  const final = serverPVs(); ok(final.length === 4 && new Set(final).size === 4, 'server has 4 unique vouchers: ' + final.join(', '));
  ok(d.querySelectorAll('#rows .tag').length === 0, 'no "Not synced" tags left');

  // 5b. cancelling, online: dialog needs a reason, voucher stays in the log marked Cancelled
  const rowBtn = (pv, a) => [...d.querySelectorAll('#rows tr')].find(r => r.querySelector('b').textContent === pv).querySelector('[data-a="' + a + '"]');
  const byPV = pv => fake.tables.vouchers.find(v => v.pv_no === pv);
  rowBtn('10-2026-021', 'cancel').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok(!$('#cx-dlg').classList.contains('hidden') && $('#cx-go').disabled, 'cancel dialog opens and the button is disabled without a reason');
  type('#cx-reason', 'ab'); ok($('#cx-go').disabled, 'a 2-letter reason is not enough');
  type('#cx-reason', 'Wrong amount entered'); ok(!$('#cx-go').disabled, 'a real reason enables the button');
  click('#cx-go');
  ok(await until(() => byPV('10-2026-021') && byPV('10-2026-021').cancel_reason === 'Wrong amount entered'), 'online cancel reached the server with its reason');
  ok(byPV('10-2026-021').cancelled_at, 'server stored the cancelled date');
  const tag = () => [...d.querySelectorAll('#rows tr')].find(r => r.querySelector('b').textContent === '10-2026-021').querySelector('.cxt');
  ok(await until(() => tag() && /^Cancelled on /.test(tag().title)), 'row shows a Cancelled tag whose hover text is "' + (tag() && tag().title) + '"');
  ok(/Reason cancelled:.*Wrong amount entered/.test([...d.querySelectorAll('#rows tr')].find(r => r.querySelector('b').textContent === '10-2026-021').textContent), 'reason is shown in the log row');
  ok(!rowBtn('10-2026-021', 'cancel'), 'no Cancel button left on a cancelled voucher');
  ok(/1 cancelled/.test($('#lg-title').textContent), 'log title counts cancelled vouchers: "' + $('#lg-title').textContent + '"');

  // 5c. cancelling while offline: a voucher already on the server, and one that never reached it
  net.up = false;
  rowBtn('10-2026-023', 'cancel').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  type('#cx-reason', 'Requester withdrew'); click('#cx-go'); await sleep(250);
  ok(!byPV('10-2026-023').cancelled_at, 'offline cancel has not reached the server yet');
  ok(/Offline/.test($('#net').textContent) && /1 saved/.test($('#net').textContent), 'offline cancel is queued ("' + $('#net').textContent + '")');
  click('#v-new'); await make('Dina', '450'); // 10-2026-025, offline
  ok(!$('#v-cancel').classList.contains('hidden'), 'Cancel voucher button is on the voucher view');
  click('#v-cancel'); type('#cx-reason', 'Entered twice by mistake'); click('#cx-go'); await sleep(300);
  ok(d.querySelectorAll('#paper .stamp').length === 2, 'CANCELLED stamp is drawn on both copies of the voucher');
  ok($('#v-badge').textContent.startsWith('Cancelled'), 'view badge says "' + $('#v-badge').textContent + '"');
  net.up = true; w.dispatchEvent(new w.Event('online'));
  ok(await until(() => $('#net').classList.contains('hidden') && byPV('10-2026-023').cancelled_at && byPV('10-2026-025')), 'reconnect: both offline cancellations synced and pill cleared');
  ok(byPV('10-2026-023').cancel_reason === 'Requester withdrew', 'queued cancel kept its reason');
  ok(byPV('10-2026-025').cancel_reason === 'Entered twice by mistake' && byPV('10-2026-025').cancelled_at, 'voucher cancelled before syncing arrived already cancelled');
  select('#o-status', 'cancelled');
  ok(d.querySelectorAll('#rows tr td:first-child b').length === 3, 'status filter "Cancelled only" shows 3 rows');
  select('#o-status', 'active');
  ok(d.querySelectorAll('#rows tr td:first-child b').length === 2, 'status filter "Active only" shows 2 rows');
  select('#o-status', '');
  net.up = false;

  // 6. restart offline from the saved copy
  const dom2 = new JSDOM(html, { url: B + '/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w2 = dom2.window; w2.indexedDB = indexedDB; net.up = false; w2.fetch = w.fetch;
  w2.eval(fs.readFileSync(APP + '/public/app.js', 'utf8'));
  const d2 = w2.document;
  ok(await until(() => d2.querySelectorAll('#rows tr td:first-child b').length === 5, 12000), 'cold start while offline: app opens from the saved log (5 rows)');
  ok(d2.querySelector('#login').classList.contains('hidden'), 'cold start while offline: no login wall');
  ok(d2.querySelectorAll('#rows .cxt').length === 3, 'cold start while offline: cancelled marks and reasons are kept');
  console.log(fails ? '\n' + fails + ' FAILED' : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
