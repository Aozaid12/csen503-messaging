// Live server metrics.
// Counters are updated by chat.js. Once per second we turn them into rates
// and push a snapshot to every open metrics page (Server-Sent Events).

const startTime = Date.now();

const totals = { messages: 0, framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0 };
let lastTotals = Object.assign({}, totals);

let latest = {}; // last snapshot, also served at /api/metrics
const listeners = new Set(); // open metrics pages
let getConnectionStats = () => ({}); // set by chat.js

function countIn(bytes) {
  totals.framesIn++;
  totals.bytesIn += bytes;
}

function countOut(bytes) {
  totals.framesOut++;
  totals.bytesOut += bytes;
}

function countMessage() {
  totals.messages++;
}

function setConnectionStatsSource(fn) {
  getConnectionStats = fn;
}

function tick() {
  latest = Object.assign(
    {
      uptimeSec: Math.round((Date.now() - startTime) / 1000),
      totalMessages: totals.messages,
      messagesPerSec: totals.messages - lastTotals.messages,
      framesInPerSec: totals.framesIn - lastTotals.framesIn,
      framesOutPerSec: totals.framesOut - lastTotals.framesOut,
      bytesInPerSec: totals.bytesIn - lastTotals.bytesIn,
      bytesOutPerSec: totals.bytesOut - lastTotals.bytesOut,
      totalBytesIn: totals.bytesIn,
      totalBytesOut: totals.bytesOut,
    },
    getConnectionStats()
  );
  lastTotals = Object.assign({}, totals);

  const line = 'data: ' + JSON.stringify(latest) + '\n\n';
  for (const res of listeners) res.write(line);
}

setInterval(tick, 1000);

// GET /metrics/stream  (used by client/metrics.html)
function handleStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('data: ' + JSON.stringify(latest) + '\n\n');
  listeners.add(res);
  req.on('close', () => listeners.delete(res));
}

function snapshot() {
  return latest;
}

module.exports = { countIn, countOut, countMessage, setConnectionStatsSource, handleStream, snapshot };
