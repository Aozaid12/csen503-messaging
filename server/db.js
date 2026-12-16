// sqlite database (data/chat.db), so data survives a restart
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const dataDir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });

// bench-server uses a separate test database
const dbFile = process.argv.includes('--bench') ? 'bench.db' : 'chat.db';
const db = new DatabaseSync(path.join(dataDir, dbFile));

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    salt     TEXT NOT NULL,
    hash     TEXT NOT NULL,
    created  INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token    TEXT PRIMARY KEY,
    username TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chat_groups (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    created_by TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS group_members (
    group_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    PRIMARY KEY (group_id, username)
  );

  -- seq = message number used for sync, client_id is unique so resends aren't saved twice
  CREATE TABLE IF NOT EXISTS messages (
    seq       INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id TEXT UNIQUE NOT NULL,
    from_user TEXT NOT NULL,
    to_user   TEXT NOT NULL DEFAULT '',
    group_id  INTEGER NOT NULL DEFAULT 0,
    text      TEXT NOT NULL,
    ts        INTEGER NOT NULL
  );
`);

// users and sessions
function createUser(username, salt, hash) {
  db.prepare('INSERT INTO users (username, salt, hash, created) VALUES (?, ?, ?, ?)')
    .run(username, salt, hash, Date.now());
}

function getUser(username) {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username);
}

function allUsernames() {
  return db.prepare('SELECT username FROM users ORDER BY username').all().map((r) => r.username);
}

function createSession(token, username) {
  db.prepare('INSERT INTO sessions (token, username) VALUES (?, ?)').run(token, username);
}

function getSessionUser(token) {
  const row = db.prepare('SELECT username FROM sessions WHERE token = ?').get(token);
  return row ? row.username : null;
}

function deleteSession(token) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

// groups
function createGroup(name, createdBy, members) {
  const result = db.prepare('INSERT INTO chat_groups (name, created_by) VALUES (?, ?)').run(name, createdBy);
  const groupId = Number(result.lastInsertRowid);
  const addMember = db.prepare('INSERT OR IGNORE INTO group_members (group_id, username) VALUES (?, ?)');
  for (const m of members) addMember.run(groupId, m);
  return groupId;
}

function addGroupMember(groupId, username) {
  db.prepare('INSERT OR IGNORE INTO group_members (group_id, username) VALUES (?, ?)').run(groupId, username);
}

function removeGroupMember(groupId, username) {
  db.prepare('DELETE FROM group_members WHERE group_id = ? AND username = ?').run(groupId, username);
}

function getGroupMembers(groupId) {
  return db.prepare('SELECT username FROM group_members WHERE group_id = ? ORDER BY username')
    .all(groupId).map((r) => r.username);
}

function getGroup(groupId) {
  const row = db.prepare('SELECT * FROM chat_groups WHERE id = ?').get(groupId);
  if (!row) return null;
  return { id: row.id, name: row.name, members: getGroupMembers(row.id) };
}

function getGroupsForUser(username) {
  const rows = db.prepare(
    'SELECT g.id FROM chat_groups g JOIN group_members m ON m.group_id = g.id WHERE m.username = ? ORDER BY g.id'
  ).all(username);
  return rows.map((r) => getGroup(r.id));
}

// messages
function findMessageByClientId(clientId) {
  return db.prepare('SELECT * FROM messages WHERE client_id = ?').get(clientId);
}

// if the clientId was already saved (a resend), return the old row instead
function saveMessage(clientId, from, to, groupId, text) {
  const existing = findMessageByClientId(clientId);
  if (existing) return { row: existing, duplicate: true };

  const ts = Date.now();
  const result = db.prepare(
    'INSERT INTO messages (client_id, from_user, to_user, group_id, text, ts) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(clientId, from, to, groupId, text, ts);

  const row = db.prepare('SELECT * FROM messages WHERE seq = ?').get(Number(result.lastInsertRowid));
  return { row: row, duplicate: false };
}

// private messages of this user + messages of their groups, after lastSeq
function messagesSince(username, lastSeq) {
  return db.prepare(`
    SELECT * FROM messages
    WHERE seq > ?
      AND (from_user = ? OR to_user = ?
           OR group_id IN (SELECT group_id FROM group_members WHERE username = ?))
    ORDER BY seq
  `).all(lastSeq, username, username, username);
}

module.exports = {
  createUser,
  getUser,
  allUsernames,
  createSession,
  getSessionUser,
  deleteSession,
  createGroup,
  addGroupMember,
  removeGroupMember,
  getGroup,
  getGroupMembers,
  getGroupsForUser,
  saveMessage,
  messagesSince,
};
