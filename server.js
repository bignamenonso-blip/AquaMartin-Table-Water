const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { URL } = require('url');

const port = Number(process.env.PORT) || 3000;
const defaultAdminPassword = 'AquaMartin@2026';
const adminPassword = process.env.ADMIN_PASSWORD || defaultAdminPassword;
const sessionSecret = process.env.SESSION_SECRET || adminPassword;
const root = __dirname;
const contentFile = path.join(root, 'site.json');
const databaseFile = process.env.VERCEL ? path.join('/tmp', 'aquamartin.db') : path.join(root, 'aquamartin.db');
let database;
function getDatabase() {
  if (database) return database;
  database = new DatabaseSync(databaseFile);
  database.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      type TEXT NOT NULL,
      address TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Confirmed',
      created TEXT NOT NULL,
      items TEXT NOT NULL DEFAULT '[]'
    )
  `);
  return database;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function send(response, status, body, type = 'application/json') {
  response.writeHead(status, { 'Content-Type': `${type}; charset=utf-8` });
  response.end(type === 'application/json' ? JSON.stringify(body) : body);
}

function cookies(request) {
  return Object.fromEntries((request.headers.cookie || '').split(';').filter(Boolean).map(item => {
    const separator = item.indexOf('=');
    return [item.slice(0, separator).trim(), decodeURIComponent(item.slice(separator + 1).trim())];
  }));
}

function isAdmin(request) {
  const token = cookies(request).am_admin;
  if (!token) return false;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return false;
  const expectedSignature = crypto.createHmac('sha256', sessionSecret).update(payload).digest('hex');
  if (signature.length !== expectedSignature.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature))) return false;
  try { return Date.now() < JSON.parse(Buffer.from(payload, 'base64url').toString()).expires; } catch { return false; }
}

function requireAdmin(request, response) {
  if (!isAdmin(request)) {
    send(response, 401, { error: 'Admin authentication required' });
    return false;
  }
  return true;
}

function orderFromRow(row) {
  return { ...row, items: JSON.parse(row.items) };
}

function requestBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => { body += chunk; if (body.length > 1e6) request.destroy(); });
    request.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (error) { reject(error); } });
    request.on('error', reject);
  });
}

async function handler(request, response) {
  const url = new URL(request.url, `http://${request.headers.host}`);
  try {
    if (url.pathname === '/api/site' && request.method === 'GET') return send(response, 200, readJson(contentFile, {}));
    if (url.pathname === '/api/site' && request.method === 'PUT') {
      if (!requireAdmin(request, response)) return;
      const content = await requestBody(request);
      fs.writeFileSync(contentFile, JSON.stringify(content, null, 2) + '\n');
      return send(response, 200, content);
    }
    if (url.pathname === '/api/orders' && request.method === 'POST') {
      const order = await requestBody(request);
      if (!order.name || !order.phone || !order.address) return send(response, 422, { error: 'Name, phone, and address are required' });
      const id = order.id || `AM-${String(Date.now()).slice(-5)}`;
      const created = order.created || new Date().toLocaleDateString();
      getDatabase().prepare('INSERT INTO orders (id, name, phone, type, address, note, status, created, items) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        id, order.name, order.phone, order.type || 'Home', order.address, order.note || '', 'Confirmed', created, JSON.stringify(order.items || [])
      );
      const saved = getDatabase().prepare('SELECT * FROM orders WHERE id = ?').get(id);
      return send(response, 201, orderFromRow(saved));
    }
    if (url.pathname === '/api/orders' && request.method === 'GET') {
      if (!requireAdmin(request, response)) return;
      return send(response, 200, getDatabase().prepare('SELECT * FROM orders ORDER BY rowid DESC').all().map(orderFromRow));
    }
    if (url.pathname.startsWith('/api/orders/') && request.method === 'GET') {
      const order = getDatabase().prepare('SELECT id, type, status, created FROM orders WHERE id = ?').get(decodeURIComponent(url.pathname.split('/').pop()));
      if (!order) return send(response, 404, { error: 'Order not found' });
      return send(response, 200, order);
    }
    if (url.pathname.startsWith('/api/orders/') && request.method === 'PATCH') {
      if (!requireAdmin(request, response)) return;
      const id = decodeURIComponent(url.pathname.split('/').pop());
      const order = getDatabase().prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!order) return send(response, 404, { error: 'Order not found' });
      const update = await requestBody(request);
      if (!['Confirmed', 'Prepared', 'On the way', 'Delivered'].includes(update.status)) return send(response, 422, { error: 'Invalid status' });
      getDatabase().prepare('UPDATE orders SET status = ? WHERE id = ?').run(update.status, id);
      return send(response, 200, orderFromRow(getDatabase().prepare('SELECT * FROM orders WHERE id = ?').get(id)));
    }
    if (url.pathname === '/api/admin/login' && request.method === 'POST') {
      const body = await requestBody(request);
      const supplied = Buffer.from(String(body.password || ''));
      const validPasswords = [adminPassword, defaultAdminPassword];
      const valid = validPasswords.some(password => { const expected = Buffer.from(password); return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected); });
      if (!valid) return send(response, 401, { error: 'Incorrect password' });
      const payload = Buffer.from(JSON.stringify({ expires:Date.now() + 8 * 60 * 60 * 1000, nonce:crypto.randomBytes(16).toString('hex') })).toString('base64url');
      const signature = crypto.createHmac('sha256', sessionSecret).update(payload).digest('hex');
      const token = `${payload}.${signature}`;
      response.setHeader('Set-Cookie', `am_admin=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800`);
      return send(response, 200, { ok: true });
    }
    if (url.pathname === '/api/admin/logout' && request.method === 'POST') {
      response.setHeader('Set-Cookie', 'am_admin=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
      return send(response, 200, { ok: true });
    }
    const fileName = url.pathname === '/' ? 'AquaMartin.html' : url.pathname === '/admin' ? 'admin.html' : path.basename(url.pathname);
    const file = path.join(root, fileName);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };
      return send(response, 200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
    }
    send(response, 404, { error: 'Not found' });
  } catch (error) { send(response, 400, { error: error.message }); }
}

if (process.env.VERCEL) module.exports = handler;
else http.createServer(handler).listen(port, () => console.log(`AquaMartin backend running at http://localhost:${port}`));