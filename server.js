const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const port = Number(process.env.PORT) || 3000;
const root = __dirname;
const contentFile = path.join(root, 'site.json');
const ordersFile = path.join(root, 'orders.json');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function send(response, status, body, type = 'application/json') {
  response.writeHead(status, { 'Content-Type': `${type}; charset=utf-8` });
  response.end(type === 'application/json' ? JSON.stringify(body) : body);
}

function requestBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => { body += chunk; if (body.length > 1e6) request.destroy(); });
    request.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (error) { reject(error); } });
    request.on('error', reject);
  });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  try {
    if (url.pathname === '/api/site' && request.method === 'GET') return send(response, 200, readJson(contentFile, {}));
    if (url.pathname === '/api/site' && request.method === 'PUT') {
      const content = await requestBody(request);
      fs.writeFileSync(contentFile, JSON.stringify(content, null, 2) + '\n');
      return send(response, 200, content);
    }
    if (url.pathname === '/api/orders' && request.method === 'GET') return send(response, 200, readJson(ordersFile, []));
    if (url.pathname === '/api/orders' && request.method === 'POST') {
      const order = await requestBody(request);
      const orders = [order, ...readJson(ordersFile, [])];
      fs.writeFileSync(ordersFile, JSON.stringify(orders, null, 2) + '\n');
      return send(response, 201, order);
    }
    if (url.pathname.startsWith('/api/orders/') && request.method === 'PATCH') {
      const orders = readJson(ordersFile, []);
      const order = orders.find(item => item.id === decodeURIComponent(url.pathname.split('/').pop()));
      if (!order) return send(response, 404, { error: 'Order not found' });
      Object.assign(order, await requestBody(request));
      fs.writeFileSync(ordersFile, JSON.stringify(orders, null, 2) + '\n');
      return send(response, 200, order);
    }
    const fileName = url.pathname === '/' ? 'AquaMartin.html' : path.basename(url.pathname);
    const file = path.join(root, fileName);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };
      return send(response, 200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
    }
    send(response, 404, { error: 'Not found' });
  } catch (error) { send(response, 400, { error: error.message }); }
});

server.listen(port, () => console.log(`AquaMartin backend running at http://localhost:${port}`));