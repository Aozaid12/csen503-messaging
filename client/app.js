// Chat client, runs in the phone's browser.
//
// Reliability idea:
//  - every message has a seq number given by the server
//  - we remember the highest seq we have (lastSeq)
//  - after every (re)connect we send "sync lastSeq" and the server sends
//    everything we missed -> no message loss
//  - we ignore a seq we already have -> no duplicates
//  - our own messages stay in "pending" until the server sends them back,
//    and pending ones are resent after a reconnect (the server ignores
//    a clientId it already saved)

const PROTOCOLS = { json: window.JsonProtocol, text: window.TextProtocol };

const state = {
  protocolName: localStorage.getItem('protocol') || 'json',
  token: localStorage.getItem('token'),
  me: null,
  lastSeq: 0,
  syncing: false,
  seen: new Set(), // seq numbers we already have
  chats: {}, // "u:omar" or "g:3" -> list of messages
  unread: {},
  allUsers: [],
  online: new Set(),
  groups: {}, // id -> { id, name, members }
  current: null, // open chat key
  pending: [], // my messages not confirmed by the server yet
  pendingAuth: null, // login/register waiting for the socket to open
};

let ws = null;
let reconnectTimer = null;
let connectStartedAt = 0;
let lastFrameTime = 0;

const $ = (id) => document.getElementById(id);

function protocol() {
  return PROTOCOLS[state.protocolName];
}

// ---------- connection ----------

function connect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;

  const scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const socket = new WebSocket(scheme + location.host + '/ws/' + state.protocolName);
  ws = socket;
  connectStartedAt = Date.now();
  setStatus('connecting');

  socket.onopen = () => {
    if (socket !== ws) return; // an old socket we already replaced
    setStatus('online');
    lastFrameTime = Date.now();
    if (state.pendingAuth) {
      sendFrame(state.pendingAuth);
      state.pendingAuth = null;
    } else if (state.token) {
      sendFrame({ type: 'resume', token: state.token });
    }
  };

  socket.onmessage = (event) => {
    if (socket !== ws) return;
    lastFrameTime = Date.now();
    let msg;
    try {
      msg = protocol().decode(event.data);
    } catch (err) {
      console.warn('Could not decode frame', event.data, err);
      return;
    }
    handleFrame(msg);
  };

  socket.onclose = () => {
    if (socket !== ws) return;
    setStatus('offline');
    if (!reconnectTimer) reconnectTimer = setTimeout(connect, 1500);
  };
}

// throw away the current socket (it may be dead without knowing it) and open a new one
function restartConnection() {
  const old = ws;
  ws = null;
  if (old) {
    try {
      old.close();
    } catch (err) {}
  }
  connect();
}

function sendFrame(msg) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(protocol().encode(msg));
  return true;
}

// Watchdog, runs every 2.5 s as long as the page is open.
// Phones (especially iPhone Safari) can leave a socket looking "open" or stuck
// "connecting" after the app was in the background, so we never trust it:
//  - closed socket                     -> reconnect
//  - still connecting after 5 s        -> start over
//  - open but nothing heard for 8 s    -> reconnect
//  - otherwise send a ping (the server answers with pong)
function checkConnection() {
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    restartConnection();
  } else if (ws.readyState === WebSocket.CONNECTING) {
    if (Date.now() - connectStartedAt > 5000) restartConnection();
  } else if (Date.now() - lastFrameTime > 8000) {
    restartConnection();
  } else {
    sendFrame({ type: 'ping', t: Date.now() });
  }
}
setInterval(checkConnection, 2500);

// coming back to the page (switched apps, unlocked phone, back button)
function onPageBack() {
  if (document.visibilityState !== 'visible') return;
  // timers were frozen in the background, so a quiet socket is probably dead
  if (!ws || ws.readyState !== WebSocket.OPEN || Date.now() - lastFrameTime > 5000) {
    restartConnection();
  } else {
    sendFrame({ type: 'ping', t: Date.now() });
  }
}
document.addEventListener('visibilitychange', onPageBack);
window.addEventListener('pageshow', onPageBack);
window.addEventListener('focus', onPageBack);

// network came back (e.g. airplane mode off) -> reconnect right away
window.addEventListener('online', restartConnection);
window.addEventListener('offline', () => setStatus('offline'));

// ---------- incoming frames ----------

function handleFrame(msg) {
  switch (msg.type) {
    case 'loginok':
      onLoggedIn(msg);
      break;
    case 'error':
      onServerError(msg.text);
      break;
    case 'users':
      state.allUsers = msg.all;
      state.online = new Set(msg.online);
      renderChatList();
      break;
    case 'group':
      state.groups[msg.id] = { id: msg.id, name: msg.name, members: msg.members };
      renderChatList();
      if (state.current === 'g:' + msg.id) renderMessages();
      break;
    case 'msg':
      onChatMessage(msg);
      break;
    case 'synced':
      state.syncing = false;
      state.lastSeq = Math.max(state.lastSeq, msg.lastSeq);
      break;
    case 'pong':
      break;
  }
}

function onLoggedIn(msg) {
  if (state.me && state.me !== msg.username) resetChats();
  state.me = msg.username;
  state.token = msg.token;
  localStorage.setItem('token', msg.token);
  showApp();

  // get everything we missed, then resend anything still pending
  state.syncing = true;
  sendFrame({ type: 'sync', lastSeq: state.lastSeq });
  for (const p of state.pending) sendFrame(p);
}

function onServerError(text) {
  if (text.startsWith('Session expired')) {
    logoutLocal(text);
  } else if (!state.me) {
    $('loginError').textContent = text;
  } else {
    toast(text);
  }
}

function chatKeyOf(m) {
  if (m.groupId) return 'g:' + m.groupId;
  return 'u:' + (m.from === state.me ? m.to : m.from);
}

function onChatMessage(m) {
  // the server confirmed one of my messages
  if (m.from === state.me) {
    state.pending = state.pending.filter((p) => p.clientId !== m.clientId);
  }

  if (state.seen.has(m.seq)) {
    // duplicate, ignore it
    if (chatKeyOf(m) === state.current) renderMessages();
    return;
  }
  state.seen.add(m.seq);
  // while a sync is running, lastSeq is set when it finishes ("synced")
  if (!state.syncing && m.seq > state.lastSeq) state.lastSeq = m.seq;

  const key = chatKeyOf(m);
  if (!state.chats[key]) state.chats[key] = [];
  const list = state.chats[key];
  list.push(m);
  if (list.length > 1 && list[list.length - 2].seq > m.seq) list.sort((a, b) => a.seq - b.seq);

  if (key !== state.current && m.from !== state.me) {
    state.unread[key] = (state.unread[key] || 0) + 1;
  }
  renderChatList();
  if (key === state.current) renderMessages();
}

// ---------- user actions ----------

function sendAuth(type) {
  const frame = { type: type, username: $('username').value.trim(), password: $('password').value };
  $('loginError').textContent = '';
  if (!sendFrame(frame)) {
    state.pendingAuth = frame;
    restartConnection();
  }
}

function sendChatMessage() {
  const text = $('messageInput').value;
  if (!state.current || text.trim() === '') return;

  // clientId is unique per message, the server uses it to drop resends
  const clientId = state.me + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const [kind, id] = splitKey(state.current);
  const frame = kind === 'g'
    ? { type: 'gsend', clientId: clientId, groupId: Number(id), text: text }
    : { type: 'send', clientId: clientId, to: id, text: text };

  state.pending.push(frame);
  sendFrame(frame); // if we are offline it stays pending and is sent after reconnect
  $('messageInput').value = '';
  renderMessages();
}

function logoutLocal(reason) {
  state.token = null;
  state.me = null;
  localStorage.removeItem('token');
  resetChats();
  document.body.classList.remove('in-chat');
  $('appScreen').classList.add('hidden');
  $('loginScreen').classList.remove('hidden');
  $('loginError').textContent = reason || '';
}

function resetChats() {
  state.lastSeq = 0;
  state.syncing = false;
  state.seen = new Set();
  state.chats = {};
  state.unread = {};
  state.groups = {};
  state.pending = [];
  state.current = null;
}

// ---------- rendering ----------

function splitKey(key) {
  const i = key.indexOf(':');
  return [key.slice(0, i), key.slice(i + 1)];
}

function chatTitle(key) {
  const [kind, id] = splitKey(key);
  if (kind === 'g') return state.groups[id] ? '# ' + state.groups[id].name : 'Group';
  return id;
}

function showApp() {
  $('loginScreen').classList.add('hidden');
  $('appScreen').classList.remove('hidden');
  $('meName').textContent = state.me;
  renderChatList();
  renderMessages();
}

function setStatus(status) {
  $('loginStatus').textContent = status;
  $('statusDot').className = 'dot ' + (status === 'online' ? 'online' : 'offline');
  const name = state.protocolName === 'json' ? 'A: JSON' : 'B: ChatText';
  $('protoLabel').textContent = 'Protocol ' + name + ' - ' + status;
}

function renderChatList() {
  const list = $('chatList');
  list.innerHTML = '';

  const keys = [];
  for (const id of Object.keys(state.groups)) keys.push('g:' + id);
  const others = state.allUsers.filter((u) => u !== state.me);
  others.sort((a, b) => Number(state.online.has(b)) - Number(state.online.has(a)) || a.localeCompare(b));
  for (const u of others) keys.push('u:' + u);

  for (const key of keys) {
    const li = document.createElement('li');
    if (key === state.current) li.classList.add('active');

    const [kind, id] = splitKey(key);
    if (kind === 'u') {
      const dot = document.createElement('span');
      dot.className = 'dot ' + (state.online.has(id) ? 'online' : 'offline');
      li.appendChild(dot);
    }
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = chatTitle(key);
    li.appendChild(name);

    if (state.unread[key]) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = state.unread[key];
      li.appendChild(badge);
    }
    li.onclick = () => openChat(key);
    list.appendChild(li);
  }
}

function openChat(key) {
  state.current = key;
  state.unread[key] = 0;
  document.body.classList.add('in-chat');
  renderChatList();
  renderMessages();
}

function renderMessages() {
  const box = $('messages');
  box.innerHTML = '';
  $('chatTitle').textContent = state.current ? chatTitle(state.current) : 'Pick a chat';
  if (!state.current) return;

  const isGroup = state.current.startsWith('g:');
  const confirmed = state.chats[state.current] || [];
  const waiting = state.pending
    .filter((p) => (p.type === 'gsend' ? 'g:' + p.groupId : 'u:' + p.to) === state.current)
    .map((p) => ({ from: state.me, text: p.text, pending: true }));

  for (const m of confirmed.concat(waiting)) {
    const div = document.createElement('div');
    div.className = 'bubble' + (m.from === state.me ? ' mine' : '') + (m.pending ? ' pending' : '');

    if (isGroup && m.from !== state.me) {
      const from = document.createElement('div');
      from.className = 'from';
      from.textContent = m.from;
      div.appendChild(from);
    }
    // textContent shows the text exactly as typed (no HTML is interpreted)
    div.appendChild(document.createTextNode(m.text));

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = m.pending
      ? 'sending...'
      : new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    div.appendChild(meta);
    box.appendChild(div);
  }
  box.scrollTop = box.scrollHeight;
}

function openGroupDialog() {
  const box = $('groupMembers');
  box.innerHTML = '';
  for (const u of state.allUsers.filter((x) => x !== state.me)) {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = u;
    label.appendChild(cb);
    label.appendChild(document.createTextNode(u));
    box.appendChild(label);
  }
  $('groupName').value = '';
  $('groupDialog').classList.remove('hidden');
}

let toastTimer = null;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 3000);
}

// ---------- wire up the page ----------

$('protocolSelect').value = state.protocolName;
$('protocolSelect').onchange = (e) => {
  state.protocolName = e.target.value;
  localStorage.setItem('protocol', state.protocolName);
  restartConnection();
};

$('loginForm').onsubmit = (e) => {
  e.preventDefault();
  sendAuth('login');
};
$('registerBtn').onclick = () => sendAuth('register');

$('logoutBtn').onclick = () => {
  sendFrame({ type: 'logout' });
  logoutLocal('');
};

$('sendForm').onsubmit = (e) => {
  e.preventDefault();
  sendChatMessage();
};

$('backBtn').onclick = () => {
  state.current = null;
  document.body.classList.remove('in-chat');
  renderChatList();
};

$('newGroupBtn').onclick = openGroupDialog;
$('cancelGroupBtn').onclick = () => $('groupDialog').classList.add('hidden');
$('groupForm').onsubmit = (e) => {
  e.preventDefault();
  const members = [...$('groupMembers').querySelectorAll('input:checked')].map((cb) => cb.value);
  sendFrame({ type: 'creategroup', name: $('groupName').value.trim(), members: members });
  $('groupDialog').classList.add('hidden');
};

connect();
