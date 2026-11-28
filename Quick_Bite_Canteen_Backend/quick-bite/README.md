# Quick Bite Canteen: backend edition

Your site, unchanged in design, now running on a real server. Orders, wallet, stock and feedback live in a database, staff sign in with a password, and every device sees live updates (about 1.5 seconds).

Nothing was published. You host it yourself (guide below).

## Run it on your computer

1. Install Node.js **22.13 or newer** (https://nodejs.org). Check with `node -v`.
2. In this folder run `npm start`. There is no `npm install` step because there are no dependencies.
3. The first start prints a **staff password** once. Save it.
4. Open http://localhost:3000 for students. Open http://localhost:3000/#counter and sign in for staff.

On your phone (same Wi-Fi), open `http://<your-computer-IP>:3000`.

Change the staff password any time: `npm run set-password -- YourNewPassword` (8+ characters).
Run the self-test: `npm test` (starts a temporary server and checks 11 rules, about 15 seconds).

## What the server does

| Area | Behaviour |
|---|---|
| Orders | Saved in SQLite (`data/quickbite.db`). The server sets prices, totals, coupon and fees. The browser cannot change them. |
| Live tracking | Any device can track an order by its number. Other people see the status, but not the handover code, and only the first name. |
| Staff counter | Needs the staff password (signed cookie, 12 hours, login attempts limited). Only staff can move orders, mark dishes sold out, add samples or reset data. |
| Customers | Can cancel their own order before cooking starts, and tap "I have collected my food" on a ready pickup. Nothing else. |
| Wallet | Kept per device on the server. Cancelling a wallet order refunds it. Balance cannot go negative. |
| Demo clock | **Off by default**, so staff move orders by hand. Staff can switch it on from the counter, or start with `DEMO_CLOCK=on` for presentations. |

Payments are still **simulated**, exactly as the site's banner says. Connecting a real gateway (Razorpay and similar) is a separate job.

## Settings (environment variables)

| Name | Meaning |
|---|---|
| `PORT` | Port to listen on (default 3000). Most hosts set this for you. |
| `DATA_DIR` | Where the database lives (default `./data`). **Point this at a persistent disk.** |
| `STAFF_PASSWORD` | Sets the staff password on every start (optional). |
| `COOKIE_SECURE=1` | Set this once your site is served over https. |
| `TRUST_PROXY=1` | Set this when behind a proxy or host that forwards the visitor IP. |
| `DEMO_CLOCK=on` | Start with the demo clock on (first run only). |

## Publishing guide (when you are ready)

This is a **server** app, so static hosts (GitHub Pages, Netlify drop, Google Sites) will not work. You need a host that runs Node 22.13+ **and keeps a persistent disk or volume**. Many free tiers wipe files on restart, which would delete your orders, so check this before choosing.

**Option A: a managed host (Render, Railway, Fly.io and similar)**
1. Upload this folder (or push it to GitHub) and create a web service for a Node app.
2. Start command: `npm start`. No build step.
3. Attach a persistent disk or volume, mount it at e.g. `/data`, and set `DATA_DIR=/data`.
4. Set `STAFF_PASSWORD`, `COOKIE_SECURE=1` and `TRUST_PROXY=1`. The host provides https.
5. Open your URL, go to `/#counter`, and sign in.

**Option B: your own Linux server**
1. Install Node 22.13+, copy the folder, then `npm install -g pm2`.
2. `STAFF_PASSWORD=... COOKIE_SECURE=1 TRUST_PROXY=1 pm2 start "node --no-warnings server.js" --name quickbite`, then `pm2 save`.
3. Put Caddy or nginx in front for free https (Caddy: `yourdomain.com { reverse_proxy localhost:3000 }`).

Run **one copy** of the server only (login limits and the demo clock live in that process).

**Backups:** while the server is stopped, copy the whole `data` folder. To wipe everything, use the counter's "Reset demo data" button.

## Files

- `server.js`: the whole backend (about 200 lines, no packages)
- `public/index.html`: your website, same design; only its script now talks to the server
- `test.js`: automated checks
