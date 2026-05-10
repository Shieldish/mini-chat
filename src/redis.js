const Redis = require('ioredis');

const redis = new Redis({
  host: process.env.REDIS_HOST || 'localhost',
  port: parseInt(process.env.REDIS_PORT || '6379'),
  lazyConnect: true,
});

redis.on('error', err => console.error('[Redis]', err.message));

// Verification tokens ─ expire after 24h
const TOKEN_TTL = 60 * 60 * 24;

async function setVerifyToken(token, email) {
  await redis.set(`verify:${token}`, email, 'EX', TOKEN_TTL);
}

async function getVerifyToken(token) {
  return redis.get(`verify:${token}`);
}

async function delVerifyToken(token) {
  await redis.del(`verify:${token}`);
}

// Password-reset tokens ─ expire after 1h
const RESET_TTL = 60 * 60;

async function setResetToken(token, email) {
  await redis.set(`reset:${token}`, email, 'EX', RESET_TTL);
}

async function getResetToken(token) {
  return redis.get(`reset:${token}`);
}

async function delResetToken(token) {
  await redis.del(`reset:${token}`);
}

// Chat history ─ keep last 200 messages per room
const HISTORY_CAP = 200;

async function pushMessage(room, msg) {
  const key = `room:${room}:messages`;
  await redis.rpush(key, JSON.stringify(msg));
  await redis.ltrim(key, -HISTORY_CAP, -1);
}

async function getRoomHistory(room) {
  const key = `room:${room}:messages`;
  const raw = await redis.lrange(key, 0, -1);
  return raw.map(s => JSON.parse(s));
}

// Replace a message in the list with a tombstone {deleted:true}
async function deleteMessage(room, msgId) {
  const key = `room:${room}:messages`;
  const raw = await redis.lrange(key, 0, -1);
  for (let i = 0; i < raw.length; i++) {
    const msg = JSON.parse(raw[i]);
    if (msg.id === msgId) {
      const tombstone = { ...msg, deleted: true, content: null, filename: null };
      await redis.lset(key, i, JSON.stringify(tombstone));
      return tombstone;
    }
  }
  return null;
}

module.exports = {
  redis,
  setVerifyToken, getVerifyToken, delVerifyToken,
  setResetToken,  getResetToken,  delResetToken,
  pushMessage, getRoomHistory, deleteMessage,
};
