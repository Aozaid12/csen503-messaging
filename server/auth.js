// register / login, passwords are stored as scrypt hash + salt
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

// returns a session token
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

// returns a session token or throws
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

// the phone keeps this token to log back in after reconnecting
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
