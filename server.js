require('dotenv').config();
const express   = require('express');
const http      = require('http');
const path      = require('path');
const { Server }= require('socket.io');
const session   = require('express-session');
const { createClient } = require('ioredis');
const RedisStore = require('connect-redis').default;
const { v4: uuidv4 } = require('uuid');
const fs        = require('fs');

const { redis, pushMessage, getRoomHistory, deleteMessage } = require('./src/redis');
const authRouter   = require('./routes/auth');
const uploadRouter = require('./routes/upload');

// ── Ensure upload dirs exist ──────────────────────────
['public/uploads/images','public/uploads/audio','public/uploads/videos','public/uploads/files']
  .forEach(d => fs.mkdirSync(d, { recursive: true }));

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { maxHttpBufferSize: 50e6 });

// ── View engine ───────────────────────────────────────
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// ── Static ────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));

// ── Body parsers ──────────────────────────────────────
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// ── Session (Redis store) ─────────────────────────────
const sessionMiddleware = session({
  store: new RedisStore({ client: redis }),
  secret:            process.env.SESSION_SECRET || 'dev-secret',
  resave:            false,
  saveUninitialized: false,
  cookie: {
    secure:   process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge:   7 * 24 * 60 * 60 * 1000, // 7 days
  },
});
app.use(sessionMiddleware);

// ── Share session with Socket.io ──────────────────────
io.use((socket, next) => sessionMiddleware(socket.request, {}, next));

// ── Routes ────────────────────────────────────────────
app.get('/', (req, res) => res.redirect(req.session.userId ? '/chat' : '/auth/login'));
app.use('/auth',   authRouter);
app.use('/upload', uploadRouter);

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.redirect('/auth/login');
  next();
}

app.get('/chat', requireAuth, (req, res) => {
  res.render('chat', {
    user: {
      id:       req.session.userId,
      username: req.session.username,
      email:    req.session.email,
    },
  });
});

// ── In-memory online state (Redis stores history) ─────
const online = new Map(); // socketId → { id, username, email, color, initials, room }

function stringToColor(str) {
  const palette = ['#e74c3c','#e67e22','#f1c40f','#2ecc71','#1abc9c','#3498db','#9b59b6','#e91e63','#00bcd4','#ff5722'];
  let h = 0;
  for (const c of str) h = c.charCodeAt(0) + ((h << 5) - h);
  return palette[Math.abs(h) % palette.length];
}

function getRoomOnline(room) {
  return [...online.values()].filter(u => u.room === room);
}

// All connected users, deduplicated by user.id (multiple tabs = one entry)
function getAllOnline() {
  const seen = new Set();
  return [...online.values()].filter(u => {
    if (seen.has(u.id)) return false;
    seen.add(u.id); return true;
  });
}

function broadcastOnlineList() {
  io.emit('online-users', getAllOnline());
}

// ── Socket.io ─────────────────────────────────────────
io.on('connection', socket => {
  const sess = socket.request.session;
  if (!sess?.userId) { socket.disconnect(); return; }

  const user = {
    id:       sess.userId,
    username: sess.username,
    email:    sess.email,
    color:    stringToColor(sess.email),
    initials: sess.username.slice(0, 2).toUpperCase(),
    room:     null,
  };
  online.set(socket.id, user);

  // Personal inbox channel — receives DM deliveries regardless of current room
  socket.join('user:' + user.id);

  // Tell everyone this user came online
  broadcastOnlineList();

  // ── join-room ──
  socket.on('join-room', async rawRoom => {
    const prev = user.room;
    if (prev) {
      socket.leave(prev);
      // Don't broadcast user-left for DM rooms — they're private
      if (!prev.startsWith('dm:')) {
        io.to(prev).emit('user-left', { user, roomUsers: getRoomOnline(prev) });
      }
    }

    const room = (rawRoom || '').trim() || 'General';
    user.room = room;
    socket.join(room);

    const history = await getRoomHistory(room);
    socket.emit('room-history', { room, messages: history, roomUsers: getRoomOnline(room) });

    // Don't broadcast user-joined for DM rooms
    if (!room.startsWith('dm:')) {
      io.to(room).emit('user-joined', { user, roomUsers: getRoomOnline(room) });
    }
  });

  // ── message ──
  socket.on('message', async data => {
    if (!user.room) return;

    const msg = {
      id:        uuidv4(),
      type:      data.type || 'text',
      content:   data.content,
      filename:  data.filename  || null,
      filesize:  data.filesize  || null,
      // Reply quote — only carry safe fields
      replyTo:   data.replyTo ? {
        id:       data.replyTo.id,
        username: data.replyTo.username,
        content:  data.replyTo.content,
        type:     data.replyTo.type,
      } : null,
      sender: {
        id:       user.id,
        username: user.username,
        email:    user.email,
        color:    user.color,
        initials: user.initials,
      },
      room:      user.room,
      timestamp: Date.now(),
    };

    await pushMessage(user.room, msg);

    if (user.room.startsWith('dm:')) {
      // Deliver to both participants' personal channels so the recipient
      // receives it even if they haven't opened the DM conversation yet
      const [, uid1, uid2] = user.room.split(':');
      io.to('user:' + uid1).emit('message', msg);
      io.to('user:' + uid2).emit('message', msg);
    } else {
      io.to(user.room).emit('message', msg);
    }
  });

  // ── delete-msg ──
  socket.on('delete-msg', async ({ msgId, room }) => {
    if (!room || !msgId) return;
    // Fetch the message first to verify ownership
    const history = await getRoomHistory(room);
    const msg = history.find(m => m.id === msgId);
    if (!msg || msg.sender.id !== user.id) return; // only owner can delete

    const tombstone = await deleteMessage(room, msgId);
    if (!tombstone) return;

    // Deliver to both sides of a DM, or the whole room
    if (room.startsWith('dm:')) {
      const [, uid1, uid2] = room.split(':');
      io.to('user:' + uid1).emit('msg-deleted', { msgId, room });
      io.to('user:' + uid2).emit('msg-deleted', { msgId, room });
    } else {
      io.to(room).emit('msg-deleted', { msgId, room });
    }
  });

  // ── typing ──
  socket.on('typing', isTyping => {
    if (!user.room) return;
    socket.to(user.room).emit('typing', { username: user.username, isTyping });
  });

  // ── disconnect ──
  socket.on('disconnect', () => {
    if (user.room && !user.room.startsWith('dm:')) {
      io.to(user.room).emit('user-left', { user, roomUsers: getRoomOnline(user.room) });
    }
    online.delete(socket.id);
    broadcastOnlineList();
  });
});

// ── Start ─────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`MiniChat running → http://localhost:${PORT}`));
