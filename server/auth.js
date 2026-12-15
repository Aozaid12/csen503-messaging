// Registration and login.
// Passwords are never stored in plain text: we store a random salt and the
// scrypt hash of (password + salt). scrypt is built into Node's crypto module.

const crypto = require('crypto');
const db = require('./db');

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function checkUsername(username) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9_]{2,20}$/.test(username)) {
    throw new Error('Username must be 2-20 letters, numbers or _');
  }
}

// returns a new session token
function register(username, password) {
  checkUsername(username);
  if (typeof password !== 'string' || password.length < 4) {
    throw new Error('Password must be at least 4 characters');
  }
  if (db.getUser(username)) {
    throw new Error('Username already taken');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  db.createUser(username, salt, hashPassword(password, salt));
  return newSession(username);
}

// returns a new session token, or throws if the password is wrong
function login(username, password) {
  const user = db.getUser(String(username || ''));
  if (!user) throw new Error('Wrong username or password');

  const given = Buffer.from(hashPassword(String(password || ''), user.salt), 'hex');
  const stored = Buffer.from(user.hash, 'hex');
  if (!crypto.timingSafeEqual(given, stored)) {
    throw new Error('Wrong username or password');
  }
  return newSession(username);
}

// the client keeps the token so it can log back in by itself after a reconnect
function newSession(username) {
  const token = crypto.randomBytes(24).toString('hex');
  db.createSession(token, username);
  return token;
}

function resume(token) {
  return db.getSessionUser(String(token || ''));
}

function logout(token) {
  db.deleteSession(String(token || ''));
}

module.exports = { register, login, resume, logout };
