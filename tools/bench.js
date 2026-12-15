// Performance test tool
//
// Opens test clients on THIS laptop and connects them to the server over Wi-Fi.
// Each client sends messages to the next client. Because sender and receiver run
// in the same program, one clock measures the time from send to arrival.
//
// 1. On the server laptop:   npm run bench-server   (uses a separate test database)
// 2. On this laptop, from the project folder, for example:
//      node tools/bench.js --host 192.168.1.5 --protocol json --clients 2 --label near
//      node tools/bench.js --host 192.168.1.5 --protocol text --clients 2
//      node tools/bench.js --host 192.168.1.5 --protocol json --clients 25
//
// Options:
//   --host      server IP (default localhost)       --port      default 3000
//   --protocol  json or text (default json)         --clients   number of clients (default 2)
//   --messages  rounds, each client sends 1 per round (default 20)
//   --size      characters per message (default 50) --label     any note, e.g. near / far
//
// Every run is added as one line to tools/results.csv.

const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const jsonProtocol = require('../protocols/jsonProtocol');
const textProtocol = require('../protocols/textProtocol');

// ---------- read options ----------

const options = { host: 'localhost', port: 3000, protocol: 'json', clients: 2, messages: 20, size: 50, label: '' };
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
  const key = args[i].replace(/^--/, '');
  if (!(key in options)) {
    console.log('Unknown option: ' + args[i]);
    process.exit(1);
  }
  options[key] = typeof options[key] === 'number' ? Number(args[i + 1]) : args[i + 1];
}
if (options.clients < 2) options.clients = 2;
const protocol = options.protocol === 'text' ? textProtocol : jsonProtocol;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- test clients ----------

const sentAt = new Map(); // clientId -> time it was sent
const latencies = [];
const sendFrameBytes = [];
const msgFrameBytes = [];

function startClient(index) {
  return new Promise((resolve, reject) => {
    const username = 'bench_' + index;
    const ws = new WebSocket(`ws://${options.host}:${options.port}/ws/${protocol.name}`);
    const client = { ws, username, onArrive: null };
    let triedLogin = false;

    ws.on('open', () => {
      ws.send(protocol.encode({ type: 'register', username: username, password: 'bench1234' }));
    });

    ws.on('message', (data) => {
      const raw = data.toString();
      const msg = protocol.decode(raw);

      if (msg.type === 'loginok') resolve(client);

      // user already exists from an earlier run -> log in instead
      if (msg.type === 'error' && !triedLogin && msg.text.includes('taken')) {
        triedLogin = true;
        ws.send(protocol.encode({ type: 'login', username: username, password: 'bench1234' }));
      }

      // a message from another client arrived: measure it
      if (msg.type === 'msg' && msg.from !== username && sentAt.has(msg.clientId)) {
        latencies.push(Date.now() - sentAt.get(msg.clientId));
        msgFrameBytes.push(Buffer.byteLength(raw));
        sentAt.delete(msg.clientId);
        if (client.onArrive) client.onArrive();
      }
    });

    ws.on('error', reject);
  });
}

// ---------- run ----------

async function main() {
  console.log(`Connecting ${options.clients} clients to ${options.host}:${options.port} using ${protocol.name}...`);
  const clients = [];
  for (let i = 1; i <= options.clients; i++) clients.push(await startClient(i));

  let lost = 0;
  const padding = 'x'.repeat(Math.max(0, options.size - 12));

  for (let round = 1; round <= options.messages; round++) {
    let arrived = 0;
    const allArrived = new Promise((resolve) => {
      for (const c of clients) {
        c.onArrive = () => {
          arrived++;
          if (arrived === clients.length) resolve();
        };
      }
    });

    // every client sends one message to the next client, all at the same time
    clients.forEach((c, i) => {
      const to = clients[(i + 1) % clients.length].username;
      const clientId = `${c.username}-r${round}-${Date.now()}`;
      const frame = protocol.encode({ type: 'send', clientId: clientId, to: to, text: `r${round} ${padding}` });
      sendFrameBytes.push(Buffer.byteLength(frame));
      sentAt.set(clientId, Date.now());
      c.ws.send(frame);
    });

    await Promise.race([allArrived, sleep(5000)]);
    if (arrived < clients.length) lost += clients.length - arrived;
    await sleep(50);
  }

  // ---------- results ----------

  const sorted = latencies.slice().sort((a, b) => a - b);
  const avg = (list) => (list.length ? list.reduce((s, x) => s + x, 0) / list.length : 0);
  const result = {
    samples: latencies.length,
    avgMs: avg(latencies).toFixed(1),
    minMs: sorted[0] || 0,
    medianMs: sorted[Math.floor(sorted.length / 2)] || 0,
    maxMs: sorted[sorted.length - 1] || 0,
    lost: lost,
    sendFrameBytes: avg(sendFrameBytes).toFixed(0),
    msgFrameBytes: avg(msgFrameBytes).toFixed(0),
  };

  console.log('\nResult');
  console.table(result);

  const csvFile = path.join(__dirname, 'results.csv');
  if (!fs.existsSync(csvFile)) {
    fs.writeFileSync(csvFile, 'date,label,protocol,clients,messages,size,samples,avg_ms,min_ms,median_ms,max_ms,lost,send_bytes,msg_bytes\n');
  }
  const line = [
    new Date().toISOString(), options.label, protocol.name, options.clients, options.messages, options.size,
    result.samples, result.avgMs, result.minMs, result.medianMs, result.maxMs, result.lost,
    result.sendFrameBytes, result.msgFrameBytes,
  ].join(',');
  fs.appendFileSync(csvFile, line + '\n');
  console.log('Saved to tools/results.csv');

  for (const c of clients) c.ws.close();
  process.exit(0);
}

main().catch((err) => {
  console.log('Could not run the test: ' + err.message);
  process.exit(1);
});
