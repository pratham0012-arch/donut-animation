'use strict';
// Quick Bite backend: Node 22.13+ only, no npm packages. SQLite via the built-in node:sqlite.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const PORT = +process.env.PORT || 3000, DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SECURE = process.env.COOKIE_SECURE === '1', TRUST = process.env.TRUST_PROXY === '1';
fs.mkdirSync(DIR, { recursive: true });
const db = new DatabaseSync(path.join(DIR, 'quickbite.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,nid TEXT UNIQUE,client TEXT,created INTEGER,closed INTEGER DEFAULT 0,data TEXT);
CREATE INDEX IF NOT EXISTS o_client ON orders(client);
CREATE TABLE IF NOT EXISTS wallets(client TEXT PRIMARY KEY,balance INTEGER);
CREATE TABLE IF NOT EXISTS feedback(id TEXT PRIMARY KEY,rate INTEGER,text TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS soldout(item TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT);`);
const q = s => db.prepare(s);
const kvGet = k => { const r = q('SELECT v FROM kv WHERE k=?').get(k); return r && r.v };
const kvSet = (k, v) => q('INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v));
const err = (status, message) => Object.assign(new Error(message), { status });

/* ---- staff password (scrypt hash) and session secret ---- */
const hash = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString('hex');
const setPassword = pw => { const s = crypto.randomBytes(16).toString('hex'); kvSet('pw', s + ':' + hash(pw, s)) };
function checkPassword(pw) {
  const [s, h] = (kvGet('pw') || ':').split(':'), a = Buffer.from(hash(pw, s), 'hex'), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
if (process.argv[2] === '--set-password') {
  const pw = process.argv[3]; if (!pw || pw.length < 8) { console.error('Usage: npm run set-password -- <at least 8 characters>'); process.exit(1) }
  setPassword(pw); console.log('Staff password updated.'); process.exit(0);
}
if (process.env.STAFF_PASSWORD) setPassword(process.env.STAFF_PASSWORD);
else if (!kvGet('pw')) { const pw = crypto.randomBytes(7).toString('base64url'); setPassword(pw); console.log(`\n  First run. Staff password: ${pw}\n  (shown once; change it with: npm run set-password -- <new password>)\n`) }
if (!kvGet('secret')) kvSet('secret', crypto.randomBytes(32).toString('hex'));
const SECRET = kvGet('secret');
if (kvGet('auto') === null) kvSet('auto', process.env.DEMO_CLOCK === 'on' ? 1 : 0);
let AUTO = kvGet('auto') === '1';
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const cookie = (v, age) => `qb_staff=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${SECURE ? '; Secure' : ''}`;
function isStaff(req) {
  const m = /(?:^|;\s*)qb_staff=([^;]+)/.exec(req.headers.cookie || ''); if (!m) return false;
  const [e, s] = m[1].split('.'); if (!e || !s || +e < Date.now()) return false;
  const x = Buffer.from(sign(e)), y = Buffer.from(s); return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* ---- menu, flow, rules (prices and rules live here, never trusted from the browser) ---- */
const MENU = { maggi: ['Classic Maggi', 30], cheesemaggi: ['Cheese Maggi', 50], chowmein: ['Veg Chowmein', 60], manchurian: ['Veg Manchurian', 70], samosa: ['Samosa (2 pc)', 30], pakora: ['Bread Pakora', 25], momos: ['Veg Momos (8 pc)', 60], fries: ['French Fries', 60], sandwich: ['Veg Grilled Sandwich', 50], burger: ['Aloo Tikki Burger', 45], roll: ['Paneer Kathi Roll', 70], bhature: ['Chole Bhature', 80], rajma: ['Rajma Chawal', 70], dosa: ['Masala Dosa', 80], thali: ['Veg Thali', 110], paratha: ['Aloo Paratha', 50], chai: ['Masala Chai', 15], coffee: ['Cold Coffee', 50], nimbu: ['Fresh Nimbu Pani', 25], lassi: ['Sweet Lassi', 35], jamun: ['Gulab Jamun (2 pc)', 30], brownie: ['Chocolate Brownie', 55] };
const SPOTS = ['Academic Block A', 'Academic Block B', 'Library', 'Boys hostel gate', 'Girls hostel gate', 'Sports ground'];
const FLOW = { delivery: [8, 8, 25, 8, 35, 0], pickup: [8, 8, 25, 0, 0] }; // demo-clock seconds per stage; last = final
const PAY = ['cod', 'upilater', 'upi', 'qr', 'card', 'wallet'], LATER = ['cod', 'upilater'];
const last = o => FLOW[o.type].length - 1, done = o => !!o.cancelled || o.stage === last(o);
let V = 1; const bump = () => V++;
const wallet = c => { const r = q('SELECT balance b FROM wallets WHERE client=?').get(c); return r ? r.b : 300 };
const setWallet = (c, b) => q('INSERT INTO wallets VALUES(?,?) ON CONFLICT(client) DO UPDATE SET balance=excluded.balance').run(c, b);
const nrm = s => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
const parse = r => JSON.parse(r.data);
const byId = id => { const r = q('SELECT data FROM orders WHERE nid=?').get(nrm(id)); return r && parse(r) };
const saveOrder = o => { q('UPDATE orders SET data=?,closed=? WHERE id=?').run(JSON.stringify(o), done(o) ? 1 : 0, o.id); bump() };
const advance = o => { const n = Date.now(); o.stage++; o.at[o.stage] = n; o.since = n; if (o.stage === last(o)) o.paid = true };
const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e } };
const soldOut = () => new Set(q('SELECT item FROM soldout').all().map(r => r.item));

function view(o, cid, staff) { // what each person may see of an order
  const { client, ...r } = o, mine = client === cid;
  return staff || mine ? { ...r, mine } : { ...r, mine: false, code: '----', note: '', name: String(o.name || '').split(' ')[0] };
}
function insertOrder(cid, b, sample) {
  const out = soldOut(), type = b.type === 'pickup' || b.type === 'delivery' ? b.type : null, pay = PAY.includes(b.pay) ? b.pay : null;
  if (!type || !pay) throw err(400, 'Choose how you want to get and pay for this order.');
  const name = String(b.name || '').trim().slice(0, 40); if (!name) throw err(400, 'Enter your name so the canteen can call out your order.');
  const m = new Map(); for (const i of (Array.isArray(b.items) ? b.items : []).slice(0, 40)) if (i && MENU[i.id]) m.set(i.id, Math.min(10, (m.get(i.id) || 0) + Math.max(0, Math.floor(+i.qty) || 0)));
  const items = [...m].filter(([, n]) => n > 0).map(([id, qty]) => ({ id, n: MENU[id][0], p: MENU[id][1], qty }));
  if (!items.length) throw err(400, 'Your cart is empty.');
  const gone = items.find(i => out.has(i.id)); if (gone) throw err(409, `${gone.n} just sold out. Remove it from your cart and try again.`);
  if (type === 'delivery' && !SPOTS.includes(b.spot)) throw err(400, 'Choose a delivery spot.');
  if (!sample && q('SELECT COUNT(*) c FROM orders WHERE client=? AND closed=0').get(cid).c >= 10) throw err(429, 'You already have 10 open orders. Wait for some to finish.');
  const sub = items.reduce((a, i) => a + i.p * i.qty, 0), disc = b.coupon === 'QUICK10' && sub >= 100 ? Math.min(Math.round(sub * .1), 30) : 0, fee = type === 'delivery' ? 10 : 0, total = sub - disc + fee;
  return tx(() => {
    if (pay === 'wallet') { const bal = wallet(cid); if (bal < total) throw err(402, 'Wallet balance is too low. Add demo money or pick another method.'); setWallet(cid, bal - total) }
    const d = new Date(), p = n => String(n).padStart(2, '0'), n = Date.now(); let id;
    do { id = `QB-${p(d.getMonth() + 1)}${p(d.getDate())}-${1000 + crypto.randomInt(9000)}` } while (q('SELECT 1 FROM orders WHERE nid=?').get(nrm(id)));
    const o = { id, client: cid, items, type, pay, paid: !LATER.includes(pay), stage: 0, at: [n], since: n, cancelled: 0, code: String(1000 + crypto.randomInt(9000)), name, spot: type === 'delivery' ? b.spot : '', note: String(b.note || '').trim().slice(0, 200), disc, fee, total };
    if (sample) o.sample = true;
    q('INSERT INTO orders(id,nid,client,created,closed,data) VALUES(?,?,?,?,0,?)').run(id, nrm(id), cid, n, JSON.stringify(o)); bump(); return o;
  });
}
function state(cid, staff, track) {
  const rows = staff ? q('SELECT data FROM orders WHERE closed=0 OR created>? ORDER BY created DESC LIMIT 300').all(Date.now() - 432e5) : q('SELECT data FROM orders WHERE client=? ORDER BY created DESC LIMIT 50').all(cid);
  const orders = rows.map(parse), t = track && byId(track); if (t && !orders.some(o => o.id === t.id)) orders.push(t);
  return { v: V, now: Date.now(), staff, orders: orders.map(o => view(o, cid, staff)), soldOut: Object.fromEntries([...soldOut()].map(i => [i, true])), auto: AUTO, wallet: wallet(cid), feedback: q('SELECT id,rate,text FROM feedback ORDER BY created DESC LIMIT 100').all().map(r => ({ ...r })) };
}
setInterval(() => { // demo clock, runs on the server so every device sees the same progress
  if (!AUTO) return; const now = Date.now();
  for (const r of q('SELECT data FROM orders WHERE closed=0').all()) {
    const o = parse(r); let moved = 0;
    while (!done(o)) { const d = FLOW[o.type][o.stage]; if (!d || now - o.since < d * 1000) break; o.since += d * 1000; o.stage++; o.at[o.stage] = o.since; if (o.stage === last(o)) o.paid = true; moved = 1 }
    if (moved) saveOrder(o);
  }
}, 500);

/* ---- http ---- */
const hits = new Map();
function limit(key, max, ms) { const n = Date.now(), a = (hits.get(key) || []).filter(t => n - t < ms); a.push(n); hits.set(key, a); if (a.length > max) throw err(429, 'Too many tries. Wait a few minutes and try again.') }
setInterval(() => hits.clear(), 6e5).unref();
const readBody = req => new Promise((ok, no) => { let b = '', n = 0; req.on('data', c => { n += c.length; if (n > 1e4) { no(err(413, 'Request too large')); req.destroy() } else b += c }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}) } catch { no(err(400, 'Bad request')) } }) });
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' };
const send = (res, code, obj, extra) => { res.writeHead(code, { ...HEAD, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra }); res.end(JSON.stringify(obj)) };

async function api(req, res, url) {
  const ip = (TRUST && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress, staff = isStaff(req), h = String(req.headers['x-client'] || '');
  const cid = /^[\w-]{8,64}$/.test(h) ? h : '', m = req.method, p = url.pathname;
  if (m === 'GET' && p === '/api/health') return send(res, 200, { ok: true });
  if (m === 'GET' && p === '/api/state') {
    const s = state(cid || 'anon', staff, url.searchParams.get('track') || '');
    return send(res, 200, +url.searchParams.get('since') === V ? { same: true, v: V, now: s.now } : s);
  }
  if (m !== 'POST') throw err(404, 'Not found');
  if (!/application\/json/.test(req.headers['content-type'] || '')) throw err(415, 'JSON only');
  if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw err(403, 'Blocked');
  const b = await readBody(req), need = () => { if (!cid) throw err(400, 'Missing client id') }, mustStaff = () => { if (!staff) throw err(401, 'Staff sign in required') };
  if (p === '/api/staff/login') {
    limit('login' + ip, 8, 6e5); if (!checkPassword(b.password || '')) throw err(401, 'Wrong password.');
    const e = String(Date.now() + 432e5); return send(res, 200, { ok: true }, { 'Set-Cookie': cookie(e + '.' + sign(e), 43200) });
  }
  if (p === '/api/staff/logout') return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
  if (p === '/api/orders') { need(); limit('order' + ip, 40, 6e4); const o = insertOrder(cid, b); return send(res, 200, { order: view(o, cid, false), wallet: wallet(cid) }) }
  if (p === '/api/wallet/topup') { need(); setWallet(cid, Math.min(wallet(cid) + 200, 2000)); bump(); return send(res, 200, { wallet: wallet(cid) }) }
  if (p === '/api/feedback') {
    need(); const o = byId(b.id), rate = Math.floor(+b.rate);
    if (!o || o.client !== cid || !done(o) || o.cancelled) throw err(403, 'You can only review your own finished orders.');
    if (!(rate >= 1 && rate <= 5)) throw err(400, 'Choose a rating first');
    q('INSERT OR IGNORE INTO feedback VALUES(?,?,?,?)').run(o.id, rate, String(b.text || '').trim().slice(0, 500), Date.now()); bump(); return send(res, 200, { ok: true });
  }
  let mm = /^\/api\/orders\/([^/]+)\/(cancel|advance)$/.exec(p);
  if (mm) {
    const o = byId(decodeURIComponent(mm[1])); if (!o) throw err(404, 'Order not found'); const own = cid && o.client === cid;
    if (!staff && !own) throw err(403, 'Not your order');
    if (mm[2] === 'cancel') {
      if (done(o) || o.stage >= 2) throw err(409, 'Cooking has started, so this order cannot be cancelled');
      tx(() => { o.cancelled = Date.now(); if (o.pay === 'wallet') setWallet(o.client, wallet(o.client) + o.total); saveOrder(o) });
    } else {
      if (done(o)) throw err(409, 'This order is already closed');
      if (!staff && !(o.type === 'pickup' && o.stage === 3)) throw err(403, 'Only the canteen can move this order');
      advance(o); saveOrder(o);
    }
    return send(res, 200, { order: view(o, cid, staff), wallet: wallet(cid) });
  }
  mustStaff();
  if (p === '/api/staff/sample') {
    const ids = Object.keys(MENU).filter(i => !soldOut().has(i)).sort(() => Math.random() - .5).slice(0, 2); if (!ids.length) throw err(409, 'Every dish is marked sold out');
    const type = Math.random() < .5 ? 'delivery' : 'pickup'; insertOrder('staff-sample', { items: ids.map(id => ({ id, qty: 1 })), type, pay: 'cod', name: 'Sample student', spot: 'Library' }, true); return send(res, 200, { ok: true });
  }
  if (p === '/api/staff/stock') { if (!MENU[b.id]) throw err(400, 'Unknown dish'); b.soldOut ? q('INSERT OR IGNORE INTO soldout VALUES(?)').run(b.id) : q('DELETE FROM soldout WHERE item=?').run(b.id); bump(); return send(res, 200, { ok: true }) }
  if (p === '/api/staff/settings') {
    AUTO = !!b.auto; kvSet('auto', AUTO ? 1 : 0);
    if (AUTO) for (const r of q('SELECT data FROM orders WHERE closed=0').all()) { const o = parse(r); o.since = Date.now(); saveOrder(o) }
    bump(); return send(res, 200, { ok: true });
  }
  if (p === '/api/staff/reset') { tx(() => ['orders', 'feedback', 'soldout', 'wallets'].forEach(t => db.exec('DELETE FROM ' + t))); bump(); return send(res, 200, { ok: true }) }
  throw err(404, 'Not found');
}
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { ...HEAD, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) { if (!e.status) console.error(e); send(res, e.status || 500, { error: e.status ? e.message : 'Server error. Please try again.' }) }
}).listen(PORT, () => console.log(`Quick Bite running at http://localhost:${PORT}`));
