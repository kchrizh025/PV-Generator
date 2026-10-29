# Payment Voucher Generator

Node.js (Express) backend + browser frontend + Supabase Postgres.

```
server.js     API, login, PV numbering (runs on Render)
lib.js        amount-in-words, PV number logic
public/       the web page (index.html, style.css, app.js) + offline files (sw.js, manifest.json, vendor/)
schema.sql    database tables (fresh installs: run once in Supabase)
migrations/   upgrade scripts for an existing database (run in order: 002, 003)
test/         automated tests (`npm test`, no network or database needed)
dev/          optional offline end-to-end check (see PV3 section)
render.yaml   Render blueprint
```

The browser never talks to Supabase. It calls this server's `/api/...`,
and only the server holds the Supabase secret key.

## 1. Supabase (new project)
1. Create a project and save the database password.
2. **SQL Editor > New query**: paste the *contents* of `schema.sql`, click **Run**.
3. **Project Settings > API**: copy the **Project URL** and the **service_role** key
   (newer dashboards call it the **Secret key**). Keep it private.

## 2. Try it on your computer (optional, needs Node 20+)
```
copy .env.example .env     (then fill in the values)
npm install
npm run dev
```
Open http://localhost:3000

## 3. Deploy on Render
1. Put this folder in a GitHub repository (`.env` and `node_modules` are already ignored).
2. Render: **New > Blueprint**, pick the repo (uses `render.yaml`).
   Or **New > Web Service** with Build `npm install`, Start `npm start`.
3. Set these environment variables:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | your Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | the service_role / secret key |
| `ADMIN_USER` | the username you will log in with |
| `ADMIN_PASSWORD` | a long password |
| `JWT_SECRET` | long random text (the blueprint generates it) |
| `APP_TIMEZONE` | `Asia/Manila` (default) |
| `NODE_ENV` | `production` |

4. Deploy, open the Render URL, sign in.

## Notes
- Free Render services sleep when idle; the first visit afterwards takes about a minute.
- Free Supabase projects pause after about a week without activity; resume from the dashboard.
- The server sets the date (in `APP_TIMEZONE`) and assigns the PV No., so two devices
  can't create the same number. The database also enforces unique PV numbers.
- Moving the old log from the Claude version: click **Backup** there, then **Restore** here.

## Upgrading an existing install to PV2 (sorting, filters, chronological PV numbers)
1. **Supabase first:** SQL Editor > New query > paste the *contents* of `migrations/002_pv_sort.sql` > Run.
   It is additive, safe to run twice, and fills in your existing vouchers automatically.
2. Commit and push this version to GitHub. Render redeploys by itself.
3. Open the app and hard-refresh (Ctrl+F5).

Deploying the code before step 1 makes the log fail to load (the new columns would not exist yet).
To roll back, `git revert` the commit; the extra database columns do no harm to the old code.

### What changed
- **Log ordering:** sort by PV No. (chronological), date requested, requester or amount, in either
  direction. Click a column heading or use the Sort by box. Filter by requester and by date range.
  Ties are always broken by PV No.
- **Chronological PV numbers:** stored as year / month / sequence, so `01-2027-001` correctly sorts after
  `10-2026-021`. `10-2026-21` and `10-2026-021` count as the same number.
- **Numbering fix:** the next number now comes from the highest sequence *in the month of the date
  requested*, so a backdated voucher gets a number in its own month instead of clashing.
- **Export CSV** follows the current sort, requester and date filters. **Backup** is always the full log.

### API
`GET /api/vouchers?sort=pv|date|requester|amount&dir=asc|desc&requester=<name>&from=YYYY-MM-DD&to=YYYY-MM-DD`
(default: chronological by PV, oldest first). `GET /api/next-pv?date=YYYY-MM-DD`.

### Not changed
Deleting a voucher still removes it, so its number can be reused if it was the highest in its month.
A "void" status that keeps the number would avoid that; it is not part of PV2.

## PV3: offline mode (laptop + Android phone)

The app can now be installed on a phone and used with no connection. Vouchers made offline are saved
on the device and sent to the server automatically once it is reachable again.

### Upgrading
No database change. Commit and push; Render redeploys. Open the app once online on each device
(hard-refresh the laptop with Ctrl+F5) so the browser saves the app for offline use.

### Android phone setup
1. In Chrome, open your Render address and sign in (needs internet, once).
2. Chrome menu (three dots) > **Install app** (or **Add to Home screen**). Open it from the new icon once while online.
3. From then on it opens instantly even with no signal, or while Render is still waking up.

### How it works
- **App files** are saved by a service worker (`public/sw.js`) and open from the saved copy first, then refresh in the background.
  PDF libraries are now served from `public/vendor/` instead of a CDN so PDF download works offline.
- **Log and settings** are copied to the device (IndexedDB) after every load, so the log can be viewed, searched, sorted and exported offline.
- **New vouchers** are saved on the device first (print / PDF work immediately), then sent to `POST /api/sync`.
  Each voucher has its own id, so a retry after a dropped connection never creates a duplicate.
- **Status pill** under the title: *Offline*, *N waiting to sync*, *Sign in to sync* or *N need your attention*. Tap it to sync or re-check the connection.
- Sync is tried right away, when the connection returns, when the app is reopened, and every 30 seconds while anything is waiting.

### Two devices and PV numbers
While online, the next PV No. is requested from the server, so laptop and phone stay in step.
If both devices make a voucher in the same month while the phone is offline, they may pick the same number.
The server never overwrites or renumbers anything; the phone shows a **Needs your attention** card with both vouchers.
Choose a new number, tap **Use this number & sync**, and reprint if the old number was already printed.
If it is a true duplicate, **Discard** it.

### Limits
- First sign-in, restoring a backup, saving numbering settings and deleting a synced voucher need internet. Pending (unsynced) vouchers can be deleted offline.
- Signing out removes the saved log from the device but keeps unsynced vouchers until they are sent.
- Android clears site data if you clear Chrome's storage. The pill shows anything not yet synced; sync before clearing data.
- When you change any file listed in `SHELL` in `public/sw.js`, bump `VERSION` there so devices pick up the new files.
- Backup and CSV export are now built on the device, so they also work offline and include vouchers not yet synced.

### API
`POST /api/sync` with `{items:[{id,pv,date,amount,purpose,requester,createdAt}]}` returns
`{results:[{id,status:'ok'|'conflict'|'invalid',voucher?,existing?,error?}]}`.

### Optional offline check
`npm install --no-save jsdom fake-indexeddb` then `node dev/offline-e2e.js` simulates going offline, a PV number clash, reconnecting and a cold start offline.

## PV4: cancelling vouchers

### Upgrading (do the database step first)
1. **Supabase:** SQL Editor > New query > paste the *contents* of `migrations/003_cancel_vouchers.sql` > Run.
   Additive and safe to run twice; existing vouchers are untouched (they simply show as active).
2. Commit and push; Render redeploys. Reload the app on each device (laptop: Ctrl+F5; phone: close and reopen it twice so the new version is picked up).

### Using it
- Click **Cancel** on a log row (or **Cancel voucher** while a voucher is open). A box asks for the **reason**, which is required (at least 3 characters).
- The voucher **stays in the log** marked **Cancelled**: PV No. and amount struck through, the reason shown under the purpose,
  and hovering the Cancelled tag shows the date and time it was cancelled. Its PV No. is **never reused**.
- A cancelled voucher prints and downloads with a **CANCELLED** stamp (date and reason) over both copies.
- The log's count and peso total ignore cancelled vouchers; the heading shows how many are cancelled.
- **Reports:** set **Status** to *Cancelled only* (optionally sort by *Date cancelled*, or filter by requester / date range) and use
  **Export CSV**. The CSV now has three extra columns: **Status**, **Cancelled on**, **Cancel reason**. Backup and Restore keep cancellations too.
- Works offline: a cancellation is saved on the device and sent when the connection returns. Cancelling a voucher that has not synced yet
  sends it already cancelled. Cancelling twice (for example from two devices) keeps the first date and reason.
- There is no un-cancel, so the record stays trustworthy. **Delete** still exists for any voucher and removes it completely; if you want
  the cancelled record to be permanent, we can remove Delete for cancelled vouchers.

### API
`POST /api/vouchers/:id/cancel` with `{reason, cancelledAt?}` returns the updated voucher (idempotent).
`GET /api/vouchers?status=cancelled|active` and `sort=cancelled` are available; `/api/export.csv` accepts the same parameters.
