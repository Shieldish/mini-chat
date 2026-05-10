/* global ME, io */
const socket = io();

// ── DOM refs ──
const roomList      = document.getElementById('roomList');
const userList      = document.getElementById('userList');
const messagesEl    = document.getElementById('messages');
const msgInput      = document.getElementById('msgInput');
const sendBtn       = document.getElementById('sendBtn');
const typingContent = document.getElementById('typingContent');
const typingText    = document.getElementById('typingText');
const roomTitle     = document.getElementById('roomTitle');
const memberCount   = document.getElementById('memberCount');
const newRoomInput  = document.getElementById('newRoomInput');
const createRoomBtn = document.getElementById('createRoomBtn');
const imgInput      = document.getElementById('imgInput');
const audioInput    = document.getElementById('audioInput');
const videoInput    = document.getElementById('videoInput');
const recordBtn     = document.getElementById('recordBtn');
const uploadOverlay = document.getElementById('uploadOverlay');
const uploadLabel   = document.getElementById('uploadLabel');
const myAvatar      = document.getElementById('myAvatar');
const muteBtn       = document.getElementById('muteBtn');
const toastContainer= document.getElementById('toastContainer');

let currentRoom   = 'General';
let typingTimer   = null;
let amTyping      = false;
let mediaRecorder = null;
let audioChunks   = [];
let muted         = false;

// Tracks who is currently typing: Set of usernames
const typersSet = new Set();

// ── Audio context (lazy-init on first user gesture) ──
let audioCtx = null;
function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}

function playTone(freq, duration, type = 'sine', gain = 0.15) {
  if (muted) return;
  try {
    const ctx  = getAudioCtx();
    const osc  = ctx.createOscillator();
    const vol  = ctx.createGain();
    osc.connect(vol);
    vol.connect(ctx.destination);
    osc.type      = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    vol.gain.setValueAtTime(gain, ctx.currentTime);
    vol.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + duration);
  } catch { /* AudioContext blocked */ }
}

// Message received sound — soft "pop"
function soundReceive() { playTone(880, 0.12, 'sine', 0.12); }
// Message sent sound — lighter click
function soundSend()    { playTone(1100, 0.08, 'sine', 0.08); }
// Join sound
function soundJoin()    { playTone(660, 0.15, 'triangle', 0.07); }

// ── Browser notifications ──
if (Notification.permission === 'default') Notification.requestPermission();

function notify(title, body, icon) {
  if (muted || document.visibilityState === 'visible') return;
  if (Notification.permission !== 'granted') return;
  const n = new Notification(title, { body, icon: icon || '/favicon.ico', silent: true });
  setTimeout(() => n.close(), 4000);
}

// ── In-app toast ──
function showToast(msg) {
  if (muted || document.visibilityState !== 'visible') return;
  // Don't toast own messages
  if (msg.sender.username === ME.username && msg.sender.email === ME.email) return;

  const toast = document.createElement('div');
  toast.className = 'toast';
  const preview = msg.type === 'text'
    ? escHtml(msg.content.slice(0, 60)) + (msg.content.length > 60 ? '…' : '')
    : `sent a ${msg.type}`;
  toast.innerHTML = `
    <div class="toast-avatar" style="background:${msg.sender.color}">${escHtml(msg.sender.initials)}</div>
    <div class="toast-body">
      <strong>${escHtml(msg.sender.username)}</strong>
      <span>${preview}</span>
    </div>`;
  toastContainer.appendChild(toast);
  // Trigger animation
  requestAnimationFrame(() => toast.classList.add('toast-show'));
  setTimeout(() => {
    toast.classList.remove('toast-show');
    toast.addEventListener('transitionend', () => toast.remove(), { once: true });
  }, 3500);
}

// ── Mute toggle ──
muteBtn.addEventListener('click', () => {
  muted = !muted;
  muteBtn.textContent = muted ? '🔕' : '🔔';
  muteBtn.title = muted ? 'Unmute notifications' : 'Mute notifications';
});

// ── Avatar color ──
myAvatar.style.background = stringToColor(ME.email);

// ── Join initial room ──
socket.emit('join-room', currentRoom);

// ── Room switching ──
roomList.addEventListener('click', e => {
  const li = e.target.closest('.room-item');
  if (!li) return;
  const room = li.dataset.room;
  if (room === currentRoom) return;
  switchRoom(room);
});

createRoomBtn.addEventListener('click', () => {
  const name = newRoomInput.value.trim();
  if (!name) return;
  addRoomToList(name);
  newRoomInput.value = '';
  switchRoom(name);
});
newRoomInput.addEventListener('keydown', e => { if (e.key === 'Enter') createRoomBtn.click(); });

function switchRoom(room) {
  currentRoom = room;
  typersSet.clear();
  updateTypingBar();
  document.querySelectorAll('.room-item').forEach(li => li.classList.toggle('active', li.dataset.room === room));
  messagesEl.innerHTML = '';
  socket.emit('join-room', room);
}

function addRoomToList(name) {
  if (document.querySelector(`.room-item[data-room="${CSS.escape(name)}"]`)) return;
  const li = document.createElement('li');
  li.className = 'room-item';
  li.dataset.room = name;
  li.innerHTML = `<span class="room-hash">#</span> ${escHtml(name)}`;
  roomList.appendChild(li);
}

// ── Socket events ──
socket.on('room-history', ({ room, messages, roomUsers }) => {
  if (room !== currentRoom) return;
  messagesEl.innerHTML = '';
  messages.forEach(m => appendMessage(m, false));
  renderUsers(roomUsers);
  scrollBottom();
});

socket.on('message', msg => {
  if (msg.room !== currentRoom) return;
  const isMine = msg.sender.username === ME.username && msg.sender.email === ME.email;
  appendMessage(msg, true);
  scrollBottom();
  if (!isMine) {
    soundReceive();
    showToast(msg);
    notify(
      `${msg.sender.username} in #${msg.room}`,
      msg.type === 'text' ? msg.content : `sent a ${msg.type}`
    );
  }
});

socket.on('user-joined', ({ user, roomUsers }) => {
  renderUsers(roomUsers);
  appendSystem(`${escHtml(user.username)} joined`);
  soundJoin();
});

socket.on('user-left', ({ user, roomUsers }) => {
  renderUsers(roomUsers);
  typersSet.delete(user.username);
  updateTypingBar();
  appendSystem(`${escHtml(user.username)} left`);
});

// ── Typing: multi-user tracking ──
socket.on('typing', ({ username, isTyping }) => {
  if (isTyping) typersSet.add(username);
  else          typersSet.delete(username);
  updateTypingBar();
});

function updateTypingBar() {
  const names = [...typersSet];
  if (names.length === 0) {
    typingContent.style.display = 'none';
    typingText.textContent = '';
    return;
  }
  typingContent.style.display = 'flex';
  if (names.length === 1)      typingText.textContent = `${names[0]} is typing`;
  else if (names.length === 2) typingText.textContent = `${names[0]} and ${names[1]} are typing`;
  else                         typingText.textContent = `${names[0]}, ${names[1]} and ${names.length - 2} more are typing`;
}

// ── Render helpers ──
function appendMessage(msg, animate) {
  const div  = document.createElement('div');
  div.className = 'msg-group' + (animate ? ' msg-in' : '');
  const time = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  let content = '';
  if (msg.type === 'text') {
    content = `<div class="msg-text">${escHtml(msg.content)}</div>`;
  } else if (msg.type === 'image') {
    content = `<img class="msg-image" src="${msg.content}" alt="${escHtml(msg.filename || 'image')}" loading="lazy" onclick="openImg(this.src)">`;
  } else if (msg.type === 'audio') {
    content = `<audio class="msg-audio" src="${msg.content}" controls preload="none"></audio>`;
  } else if (msg.type === 'video') {
    content = `<video class="msg-video" src="${msg.content}" controls preload="none"></video>`;
  } else {
    content = `<a class="msg-file" href="${msg.content}" target="_blank" download>📎 ${escHtml(msg.filename || 'file')} <span style="color:var(--muted)">${formatSize(msg.filesize || 0)}</span></a>`;
  }

  div.innerHTML = `
    <div class="avatar sm" style="background:${msg.sender.color}">${escHtml(msg.sender.initials)}</div>
    <div class="msg-body">
      <div class="msg-meta">
        <span class="msg-author" style="color:${msg.sender.color}">${escHtml(msg.sender.username)}</span>
        <span class="msg-time">${time}</span>
      </div>
      ${content}
    </div>`;
  messagesEl.appendChild(div);
}

function appendSystem(text) {
  const div = document.createElement('div');
  div.className = 'msg-system';
  div.textContent = text;
  messagesEl.appendChild(div);
  scrollBottom();
}

function renderUsers(users) {
  roomTitle.textContent   = `# ${currentRoom}`;
  memberCount.textContent = `${users.length} member${users.length !== 1 ? 's' : ''}`;
  userList.innerHTML = users.map(u => `
    <li class="user-item">
      <span class="dot"></span>
      <div class="avatar sm" style="background:${u.color}">${escHtml(u.initials)}</div>
      <span>${escHtml(u.username)}</span>
    </li>`).join('');
}

// ── Send text ──
sendBtn.addEventListener('click', sendText);
msgInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); }
});

function sendText() {
  const text = msgInput.value.trim();
  if (!text) return;
  socket.emit('message', { type: 'text', content: text });
  msgInput.value = '';
  msgInput.style.height = '';
  stopTyping();
  soundSend();
}

// Auto-grow textarea
msgInput.addEventListener('input', () => {
  msgInput.style.height = 'auto';
  msgInput.style.height = msgInput.scrollHeight + 'px';
  handleTyping();
});

// ── Typing indicator ──
function handleTyping() {
  if (!amTyping) { amTyping = true; socket.emit('typing', true); }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(stopTyping, 2000);
}
function stopTyping() {
  if (amTyping) { amTyping = false; socket.emit('typing', false); }
  clearTimeout(typingTimer);
}

// ── File uploads ──
imgInput.addEventListener('change',   () => uploadFile(imgInput));
audioInput.addEventListener('change', () => uploadFile(audioInput));
videoInput.addEventListener('change', () => uploadFile(videoInput));

async function uploadFile(input) {
  const file = input.files[0];
  if (!file) return;
  input.value = '';
  showUpload(`Uploading ${file.name}…`);
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res  = await fetch('/upload', { method: 'POST', body: fd });
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    socket.emit('message', { type: data.type, content: data.url, filename: data.name, filesize: data.size });
    soundSend();
  } catch (err) {
    alert('Upload failed: ' + err.message);
  } finally {
    hideUpload();
  }
}

// ── Voice recording ──
recordBtn.addEventListener('click', async () => {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioChunks  = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = e => audioChunks.push(e.data);
    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      recordBtn.classList.remove('recording');
      recordBtn.title = 'Record voice';
      const blob = new Blob(audioChunks, { type: 'audio/webm' });
      const file = new File([blob], `voice-${Date.now()}.webm`, { type: 'audio/webm' });
      showUpload('Uploading voice message…');
      try {
        const fd = new FormData();
        fd.append('file', file);
        const res  = await fetch('/upload', { method: 'POST', body: fd });
        const data = await res.json();
        socket.emit('message', { type: 'audio', content: data.url, filename: data.name, filesize: data.size });
        soundSend();
      } catch (err) {
        alert('Upload failed: ' + err.message);
      } finally {
        hideUpload();
      }
    };
    mediaRecorder.start();
    recordBtn.classList.add('recording');
    recordBtn.title = 'Stop recording';
  } catch {
    alert('Microphone access denied.');
  }
});

// ── Image lightbox ──
window.openImg = src => {
  const overlay = Object.assign(document.createElement('div'), {
    style: 'position:fixed;inset:0;background:rgba(0,0,0,.85);display:flex;align-items:center;justify-content:center;z-index:999;cursor:zoom-out',
  });
  const img = Object.assign(document.createElement('img'), {
    src,
    style: 'max-width:90vw;max-height:90vh;border-radius:8px',
  });
  overlay.appendChild(img);
  overlay.onclick = () => overlay.remove();
  document.body.appendChild(overlay);
};

// ── Utilities ──
function scrollBottom() { messagesEl.scrollTop = messagesEl.scrollHeight; }

function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function formatSize(b) {
  if (b < 1024) return b + ' B';
  if (b < 1024 ** 2) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1024 ** 2).toFixed(1) + ' MB';
}

function stringToColor(str) {
  const p = ['#e74c3c','#e67e22','#f1c40f','#2ecc71','#1abc9c','#3498db','#9b59b6','#e91e63','#00bcd4','#ff5722'];
  let h = 0;
  for (const c of str) h = c.charCodeAt(0) + ((h << 5) - h);
  return p[Math.abs(h) % p.length];
}

function showUpload(label) { uploadLabel.textContent = label; uploadOverlay.style.display = 'flex'; }
function hideUpload()      { uploadOverlay.style.display = 'none'; }
