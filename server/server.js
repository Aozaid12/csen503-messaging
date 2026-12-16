// main file: serves the web app and handles websocket connections on port 3000
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const qrcode = require('qrcode-terminal');

const chat = require('./chat');
const metrics = require('./metrics');
const jsonProtocol = require('../protocols/jsonProtocol');
const textProtocol = require('../protocols/textProtocol');

const PORT = Number(process.env.PORT) || 3000;
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const PROTOCOLS_DIR = path.join(__dirname, '..', 'protocols');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

// send a file from the client or protocols folder
function serveFile(res, baseDir, relPath) {
  const filePath = path.normalize(path.join(baseDir, relPath));
  if (!filePath.startsWith(baseDir)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
}

// http routes
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(url.pathname);

  if (p === '/') return serveFile(res, CLIENT_DIR, 'index.html');
  if (p === '/metrics') return serveFile(res, CLIENT_DIR, 'metrics.html');
  if (p === '/metrics/stream') return metrics.handleStream(req, res);
  if (p === '/api/metrics') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(metrics.snapshot()));
  }
  if (p.startsWith('/protocols/')) return serveFile(res, PROTOCOLS_DIR, p.slice('/protocols/'.length));
  return serveFile(res, CLIENT_DIR, p);
});

// /ws/json uses protocol A, /ws/text uses protocol B
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const p = new URL(req.url, 'http://localhost').pathname;
  let protocol = null;
  if (p === '/ws/json') protocol = jsonProtocol;
  if (p === '/ws/text') protocol = textProtocol;

  if (!protocol) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    chat.handleConnection(ws, protocol, req.socket.remoteAddress);
  });
});

// find the laptop's wifi ip so phones know where to connect
function lanAddresses() {
  const list = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) list.push(net.address);
    }
  }
  // put normal wifi/hotspot ips first
  const rank = (ip) =>
    ip.startsWith('192.168.') ? 0 : ip.startsWith('172.20.10.') ? 1 : ip.startsWith('10.') ? 2 : 3;
  return list.sort((a, b) => rank(a) - rank(b));
}

// listen on all network interfaces
server.listen(PORT, '0.0.0.0', () => {
  const ips = lanAddresses();
  console.log(`Server running on port ${PORT}`);
  console.log(`  Metrics page:  http://localhost:${PORT}/metrics`);
  if (ips.length === 0) {
    console.log('  No network found. Connect the laptop to the Wi-Fi / hotspot and restart.');
    return;
  }
  for (const ip of ips) console.log(`  Phones open:   http://${ip}:${PORT}`);
  console.log('\nScan to join (first address above):');
  qrcode.generate(`http://${ips[0]}:${PORT}`, { small: true });
});
