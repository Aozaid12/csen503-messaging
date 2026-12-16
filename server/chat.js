// chat logic: connections, routing, sync, heartbeat
const WebSocket = require('ws');
const db = require('./db');
const auth = require('./auth');
const metrics = require('./metrics');

const HEARTBEAT_MS = 3000; // ping every 3 s, a client that misses a pong is dropped
const MAX_TEXT = 4000;

const connections = new Set(); // { ws, protocol, username, token, alive, rtt, pingSentAt }

// called for every new websocket
function handleConnection(ws, protocol, ip) {
  const conn = { ws, protocol, ip, username: null, token: null, alive: true, rtt: null, pingSentAt: 0 };
  connections.add(conn);
  console.log(`[+] ${ip} connected (${protocol.name}), ${connections.size} open`);

  ws.on('message', (data) => {
    const raw = data.toString();
    metrics.countIn(Buffer.byteLength(raw));

    let msg;
    try {
      msg = protocol.decode(raw);
    } catch (err) {
      sendTo(conn, { type: 'error', text: 'Bad frame: ' + err.message });
      return;
    }

    try {
      handleMessage(conn, msg);
    } catch (err) {
      sendTo(conn, { type: 'error', text: err.message });
    }
  });

  ws.on('pong', () => {
    conn.alive = true;
    conn.rtt = Date.now() - conn.pingSentAt;
  });

  // only this client is removed, the others keep working
  ws.on('close', () => removeConnection(conn));
  ws.on('error', (err) => console.log(`[!] socket error from ${ip}: ${err.message}`));
}

function removeConnection(conn) {
  if (!connections.delete(conn)) return; // already removed
  console.log(`[-] ${conn.username || conn.ip} disconnected, ${connections.size} open`);
  if (conn.username) broadcastUsers();
}

// heartbeat: drop clients that didn't answer the last ping (e.g. airplane mode)
setInterval(() => {
  for (const conn of connections) {
    if (!conn.alive) {
      conn.ws.terminate();
      removeConnection(conn);
      continue;
    }
    conn.alive = false;
    conn.pingSentAt = Date.now();
    try {
      conn.ws.ping();
    } catch (err) {
    }
  }
}, HEARTBEAT_MS);

// encode with the client's own protocol and send
function sendTo(conn, msg) {
  if (conn.ws.readyState !== WebSocket.OPEN) return;
  const raw = conn.protocol.encode(msg);
  conn.ws.send(raw);
  metrics.countOut(Buffer.byteLength(raw));
}

function sendToUsers(usernames, msg) {
  const targets = new Set(usernames);
  for (const conn of connections) {
    if (conn.username && targets.has(conn.username)) sendTo(conn, msg);
  }
}

// database row -> msg frame
function toWire(row) {
  return {
    type: 'msg',
    seq: row.seq,
    clientId: row.client_id,
    from: row.from_user,
    to: row.to_user,
    groupId: row.group_id,
    text: row.text,
    ts: row.ts,
  };
}

function onlineUsernames() {
  const names = new Set();
  for (const conn of connections) if (conn.username) names.add(conn.username);
  return [...names].sort();
}

function broadcastUsers() {
  const msg = { type: 'users', all: db.allUsernames(), online: onlineUsernames() };
  for (const conn of connections) if (conn.username) sendTo(conn, msg);
}

// handle one incoming frame
function handleMessage(conn, msg) {
  switch (msg.type) {
    case 'register':
      return loggedIn(conn, msg.username, auth.register(msg.username, msg.password));
    case 'login':
      return loggedIn(conn, msg.username, auth.login(msg.username, msg.password));
    case 'resume': {
      const username = auth.resume(msg.token);
      if (!username) throw new Error('Session expired, please log in again');
      return loggedIn(conn, username, msg.token);
    }
    case 'ping':
      return sendTo(conn, { type: 'pong', t: msg.t });
  }

  // the rest needs a logged in user
  if (!conn.username) throw new Error('Please log in first');

  switch (msg.type) {
    case 'logout':
      auth.logout(conn.token);
      conn.username = null;
      conn.token = null;
      broadcastUsers();
      return;
    case 'send':
      return handlePrivateMessage(conn, msg);
    case 'gsend':
      return handleGroupMessage(conn, msg);
    case 'creategroup':
      return handleCreateGroup(conn, msg);
    case 'addmember':
      return handleAddMember(conn, msg);
    case 'leavegroup':
      return handleLeaveGroup(conn, msg);
    case 'sync':
      return handleSync(conn, msg);
    default:
      throw new Error('Unknown message type: ' + msg.type);
  }
}

// after login: send the user's groups and update the online list
function loggedIn(conn, username, token) {
  conn.username = username;
  conn.token = token;
  sendTo(conn, { type: 'loginok', username: username, token: token });
  for (const group of db.getGroupsForUser(username)) {
    sendTo(conn, Object.assign({ type: 'group' }, group));
  }
  broadcastUsers();
}

function checkText(msg) {
  if (typeof msg.text !== 'string' || msg.text.length === 0) throw new Error('Empty message');
  if (msg.text.length > MAX_TEXT) throw new Error('Message too long');
  if (typeof msg.clientId !== 'string' || msg.clientId.length === 0) throw new Error('Missing clientId');
}

// save first, then send to sender + receiver only
function handlePrivateMessage(conn, msg) {
  checkText(msg);
  if (!db.getUser(String(msg.to))) throw new Error('No such user: ' + msg.to);

  const saved = db.saveMessage(msg.clientId, conn.username, msg.to, 0, msg.text);
  const frame = toWire(saved.row);

  if (saved.duplicate) {
    sendTo(conn, frame);
    return;
  }
  metrics.countMessage();
  sendToUsers([conn.username, msg.to], frame);
}

// one copy saved per group message, sent to every member
function handleGroupMessage(conn, msg) {
  checkText(msg);
  const members = db.getGroupMembers(Number(msg.groupId));
  if (!members.includes(conn.username)) throw new Error('You are not in this group');

  const saved = db.saveMessage(msg.clientId, conn.username, '', Number(msg.groupId), msg.text);
  const frame = toWire(saved.row);

  if (saved.duplicate) {
    sendTo(conn, frame);
    return;
  }
  metrics.countMessage();
  sendToUsers(members, frame);
}

// new group, the creator is always a member
function handleCreateGroup(conn, msg) {
  const name = String(msg.name || '').trim();
  if (!name) throw new Error('Group needs a name');

  const known = new Set(db.allUsernames());
  const members = new Set((msg.members || []).filter((m) => known.has(m)));
  members.add(conn.username);
  if (members.size < 2) throw new Error('Pick at least one other member');

  const groupId = db.createGroup(name, conn.username, [...members]);
  const group = db.getGroup(groupId);
  sendToUsers(group.members, Object.assign({ type: 'group' }, group));
}

// any member can add a user, new members also see older messages
function handleAddMember(conn, msg) {
  const groupId = Number(msg.groupId);
  const group = db.getGroup(groupId);
  if (!group || !group.members.includes(conn.username)) throw new Error('You are not in this group');

  const username = String(msg.username || '');
  if (!db.getUser(username)) throw new Error('No such user: ' + username);
  if (group.members.includes(username)) throw new Error(username + ' is already in the group');

  db.addGroupMember(groupId, username);
  const updated = db.getGroup(groupId);
  sendToUsers(updated.members, Object.assign({ type: 'group' }, updated));
}

// leaver stops getting the group's messages (live and in sync)
function handleLeaveGroup(conn, msg) {
  const groupId = Number(msg.groupId);
  const group = db.getGroup(groupId);
  if (!group || !group.members.includes(conn.username)) throw new Error('You are not in this group');

  db.removeGroupMember(groupId, conn.username);
  const updated = db.getGroup(groupId);
  sendToUsers(updated.members, Object.assign({ type: 'group' }, updated));
  sendToUsers([conn.username], { type: 'groupleft', id: groupId });
}

// send everything after lastSeq that this user can see
function handleSync(conn, msg) {
  const rows = db.messagesSince(conn.username, Number(msg.lastSeq) || 0);
  for (const row of rows) sendTo(conn, toWire(row));
  const last = rows.length ? rows[rows.length - 1].seq : Number(msg.lastSeq) || 0;
  sendTo(conn, { type: 'synced', lastSeq: last });
}

// numbers for the metrics page
metrics.setConnectionStatsSource(() => {
  let json = 0;
  let text = 0;
  let rttSum = 0;
  let rttCount = 0;
  for (const conn of connections) {
    if (conn.protocol.name === 'json') json++;
    else text++;
    if (conn.rtt !== null) {
      rttSum += conn.rtt;
      rttCount++;
    }
  }
  return {
    activeConnections: connections.size,
    jsonConnections: json,
    textConnections: text,
    onlineUsers: onlineUsernames(),
    avgPingMs: rttCount ? Math.round((rttSum / rttCount) * 10) / 10 : null,
  };
});

module.exports = { handleConnection };
