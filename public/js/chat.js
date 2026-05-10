/* global ME, io */
const socket = io();

// ── DOM refs ──
const sidebar        = document.getElementById('sidebar');
const sidebarToggle  = document.getElementById('sidebarToggle');
const sidebarClose   = document.getElementById('sidebarClose');
const sidebarBackdrop= document.getElementById('sidebarBackdrop');
const roomList       = document.getElementById('roomList');
const dmList         = document.getElementById('dmList');
const dmEmpty        = document.getElementById('dmEmpty');
const userList       = document.getElementById('userList');
const messagesEl     = document.getElementById('messages');
const msgInput       = document.getElementById('msgInput');
const sendBtn        = document.getElementById('sendBtn');
const typingContent  = document.getElementById('typingContent');
const typingText     = document.getElementById('typingText');
const roomTitle      = document.getElementById('roomTitle');
const memberCount    = document.getElementById('memberCount');
const newRoomInput   = document.getElementById('newRoomInput');
const createRoomBtn  = document.getElementById('createRoomBtn');
const imgInput       = document.getElementById('imgInput');
const audioInput     = document.getElementById('audioInput');
const videoInput     = document.getElementById('videoInput');
const pdfInput       = document.getElementById('pdfInput');
const recordBtn      = document.getElementById('recordBtn');
const uploadOverlay  = document.getElementById('uploadOverlay');
const uploadLabel    = document.getElementById('uploadLabel');
const myAvatar       = document.getElementById('myAvatar');
const muteBtn        = document.getElementById('muteBtn');
const toastContainer = document.getElementById('toastContainer');

// ── State ──
let currentRoom    = 'General';
let currentDmUser  = null;  // { id, username, email, color, initials } | null
let typingTimer    = null;
let amTyping       = false;
let mediaRecorder  = null;
let audioChunks    = [];
let muted          = false;
const typersSet    = new Set();

// DM rooms map: targetUserId → roomName
const dmRooms      = new Map();
// Unread DM counts: targetUserId → count
const dmUnread     = new Map();
// Unread room message counts: roomName → count
const roomUnread   = new Map();

// ── Audio context ──
let audioCtx = null;
function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}
function playTone(freq, dur, type = 'sine', gain = 0.12) {
  if (muted) return;
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator();
    const vol = ctx.createGain();
    osc.connect(vol); vol.connect(ctx.destination);
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    vol.gain.setValueAtTime(gain, ctx.currentTime);
    vol.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    osc.start(ctx.currentTime); osc.stop(ctx.currentTime + dur);
  } catch {}
}
const soundReceive = () => playTone(880, 0.12);
const soundSend    = () => playTone(1100, 0.08);
const soundJoin    = () => playTone(660, 0.15, 'triangle', 0.07);
const soundDm      = () => { playTone(1200, 0.08); setTimeout(() => playTone(1400, 0.08), 100); };

// ── Browser notifications ──
if (Notification.permission === 'default') Notification.requestPermission();
function notify(title, body) {
  if (muted || document.visibilityState === 'visible') return;
  if (Notification.permission !== 'granted') return;
  const n = new Notification(title, { body, silent: true });
  setTimeout(() => n.close(), 4000);
}

// ── In-app toast ──
function showToast(msg) {
  if (muted || document.visibilityState !== 'visible') return;
  if (msg.sender.username === ME.username && msg.sender.email === ME.email) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  const preview = msg.type === 'text'
    ? escHtml(msg.content.slice(0, 60)) + (msg.content.length > 60 ? '…' : '')
    : `sent a ${msg.type}`;
  toast.innerHTML = `
    <div class="toast-avatar" style="background:${msg.sender.color}">${escHtml(msg.sender.initials)}</div>
    <div class="toast-body"><strong>${escHtml(msg.sender.username)}</strong><span>${preview}</span></div>`;
  toastContainer.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('toast-show'));
  setTimeout(() => {
    toast.classList.remove('toast-show');
    toast.addEventListener('transitionend', () => toast.remove(), { once: true });
  }, 3500);
}

// ── Mute ──
muteBtn.addEventListener('click', () => {
  muted = !muted;
  muteBtn.textContent = muted ? '🔕' : '🔔';
  muteBtn.title = muted ? 'Unmute' : 'Mute notifications';
});

// ── Mobile sidebar ──
function openSidebar() {
  sidebar.classList.add('open');
  sidebarBackdrop.style.display = 'block';
  // Force reflow so the transition fires
  sidebarBackdrop.offsetHeight; // eslint-disable-line no-unused-expressions
  sidebarBackdrop.classList.add('visible');
}
function closeSidebar() {
  sidebar.classList.remove('open');
  sidebarBackdrop.classList.remove('visible');
  sidebarBackdrop.addEventListener('transitionend', () => {
    sidebarBackdrop.style.display = 'none';
  }, { once: true });
}
sidebarToggle.addEventListener('click', openSidebar);
sidebarClose.addEventListener('click',  closeSidebar);
sidebarBackdrop.addEventListener('click', closeSidebar);

// Close sidebar when a room/DM is picked on mobile
function closeSidebarOnMobile() {
  if (window.innerWidth <= 640) closeSidebar();
}

// ── Avatar color ──
myAvatar.style.background = stringToColor(ME.email);

// ── Initial room join ──
socket.emit('join-room', currentRoom);

// ── Room switching ──
roomList.addEventListener('click', e => {
  const li = e.target.closest('.room-item');
  if (!li) return;
  switchToRoom(li.dataset.room);
  closeSidebarOnMobile();
});

createRoomBtn.addEventListener('click', () => {
  const name = newRoomInput.value.trim();
  if (!name) return;
  addRoomToList(name);
  newRoomInput.value = '';
  switchToRoom(name);
  closeSidebarOnMobile();
});
newRoomInput.addEventListener('keydown', e => { if (e.key === 'Enter') createRoomBtn.click(); });

function switchToRoom(room) {
  currentDmUser = null;
  currentRoom = room;
  typersSet.clear(); updateTypingBar();
  document.querySelectorAll('.room-item').forEach(li => li.classList.toggle('active', li.dataset.room === room));
  document.querySelectorAll('.dm-item').forEach(li => li.classList.remove('active'));
  messagesEl.innerHTML = '';
  // Clear unread badge for this room
  clearRoomBadge(room);
  socket.emit('join-room', room);
}

function clearRoomBadge(room) {
  roomUnread.delete(room);
  const badge = document.getElementById('rbadge-' + room);
  if (badge) { badge.textContent = ''; badge.classList.remove('visible'); }
}

function incrementRoomBadge(room) {
  const count = (roomUnread.get(room) || 0) + 1;
  roomUnread.set(room, count);
  let badge = document.getElementById('rbadge-' + room);
  if (!badge) return; // dynamically-created rooms handled below
  badge.textContent = count > 99 ? '99+' : count;
  badge.classList.add('visible');
}

function addRoomToList(name) {
  if (document.querySelector(`.room-item[data-room="${CSS.escape(name)}"]`)) return;
  const li = document.createElement('li');
  li.className = 'room-item';
  li.dataset.room = name;
  const safeId = name.replace(/[^a-zA-Z0-9_-]/g, '_');
  li.innerHTML = `<span class="room-hash">#</span><span class="room-label">${escHtml(name)}</span><span class="room-badge" id="rbadge-${safeId}"></span>`;
  roomList.appendChild(li);
}

// ── DM (private) ──
function getDmRoomName(uid1, uid2) {
  return `dm:${[uid1, uid2].sort().join(':')}`;
}

function openDm(targetUser) {
  if (targetUser.id === ME.id) return;

  const dmRoom = getDmRoomName(ME.id, targetUser.id);
  currentDmUser = targetUser;
  currentRoom = dmRoom;
  typersSet.clear(); updateTypingBar();

  // Clear unread for this user
  dmUnread.delete(targetUser.id);
  const badge = document.querySelector(`.dm-item[data-uid="${targetUser.id}"] .dm-badge`);
  if (badge) badge.classList.remove('visible');

  // Ensure DM room exists in sidebar
  if (!dmRooms.has(targetUser.id)) {
    dmRooms.set(targetUser.id, dmRoom);
    addDmToList(targetUser);
  }

  // Update active states
  document.querySelectorAll('.room-item').forEach(li => li.classList.remove('active'));
  document.querySelectorAll('.dm-item').forEach(li =>
    li.classList.toggle('active', li.dataset.uid === targetUser.id));

  messagesEl.innerHTML = '';
  roomTitle.textContent = `@ ${targetUser.username}`;
  memberCount.textContent = 'Direct Message';

  socket.emit('join-room', dmRoom);
  closeSidebarOnMobile();
}

function addDmToList(user) {
  dmEmpty.style.display = 'none';
  if (document.querySelector(`.dm-item[data-uid="${user.id}"]`)) return;
  const li = document.createElement('li');
  li.className = 'dm-item';
  li.dataset.uid = user.id;
  li.innerHTML = `
    <div class="avatar sm" style="background:${user.color}">${escHtml(user.initials)}</div>
    <span class="dm-name">${escHtml(user.username)}</span>
    <span class="dm-badge" id="dmbadge-${user.id}">0</span>`;
  li.addEventListener('click', () => openDm(user));
  dmList.insertBefore(li, dmEmpty);
}


// ── Socket events ──
socket.on('room-history', ({ room, messages, roomUsers }) => {
  if (room !== currentRoom) return;
  messagesEl.innerHTML = '';
  messages.forEach(m => appendMessage(m, false));
  renderRoomMeta(roomUsers);
  scrollBottom();
});

socket.on('message', msg => {
  const isMine = msg.sender.id === ME.id;

  // Active room — display immediately
  if (msg.room === currentRoom) {
    appendMessage(msg, true);
    scrollBottom();
    if (!isMine) {
      msg.room.startsWith('dm:') ? soundDm() : soundReceive();
      showToast(msg);
      notify(msg.sender.username, msg.type === 'text' ? msg.content : `sent a ${msg.type}`);
    }
    return;
  }

  if (isMine) return; // own messages in other rooms — ignore

  // DM in background
  if (msg.room.startsWith('dm:')) {
    const parts = msg.room.replace('dm:', '').split(':');
    const senderId = parts.find(p => p !== ME.id);
    if (senderId) {
      const count = (dmUnread.get(senderId) || 0) + 1;
      dmUnread.set(senderId, count);
      if (!dmRooms.has(senderId)) {
        dmRooms.set(senderId, msg.room);
        addDmToList(msg.sender);
      }
      const badge = document.getElementById(`dmbadge-${senderId}`);
      if (badge) { badge.textContent = count > 99 ? '99+' : count; badge.classList.add('visible'); }
      soundDm();
      showToast(msg);
      notify(`DM from ${msg.sender.username}`, msg.type === 'text' ? msg.content : `sent a ${msg.type}`);
    }
    return;
  }

  // Regular room in background — increment badge
  incrementRoomBadge(msg.room);
  soundReceive();
  showToast(msg);
  notify(`#${msg.room} — ${msg.sender.username}`, msg.type === 'text' ? msg.content : `sent a ${msg.type}`);
});

socket.on('user-joined', ({ user, roomUsers }) => {
  renderRoomMeta(roomUsers);
  if (!currentRoom.startsWith('dm:')) appendSystem(`${escHtml(user.username)} joined`);
  soundJoin();
});

socket.on('user-left', ({ user, roomUsers }) => {
  renderRoomMeta(roomUsers);
  typersSet.delete(user.username); updateTypingBar();
  if (!currentRoom.startsWith('dm:')) appendSystem(`${escHtml(user.username)} left`);
});

socket.on('typing', ({ username, isTyping }) => {
  if (isTyping) typersSet.add(username);
  else          typersSet.delete(username);
  updateTypingBar();
});

socket.on('msg-deleted', ({ msgId, room }) => {
  if (room !== currentRoom) return;
  const el = document.querySelector(`.msg-group[data-id="${msgId}"]`);
  if (el) {
    el.classList.add('msg-deleted');
    el.querySelector('.msg-body').innerHTML =
      '<div class="msg-deleted-text">🚫 Message deleted</div>';
    el.removeAttribute('data-id'); // prevent double-delete
  }
});

// ── Reply state ──
let replyingTo = null; // { id, username, content, type }
const replyBar = (() => {
  const bar = document.createElement('div');
  bar.className = 'reply-bar';
  bar.style.display = 'none';
  bar.innerHTML = `
    <span class="reply-bar-icon">↩</span>
    <div class="reply-bar-body">
      <span class="reply-bar-name"></span>
      <span class="reply-bar-preview"></span>
    </div>
    <button class="reply-bar-cancel" title="Cancel">✕</button>`;
  bar.querySelector('.reply-bar-cancel').addEventListener('click', cancelReply);
  // Insert before the input area
  document.querySelector('.input-area').before(bar);
  return bar;
})();

function setReply(msg) {
  replyingTo = msg;
  replyBar.querySelector('.reply-bar-name').textContent  = msg.username;
  replyBar.querySelector('.reply-bar-preview').textContent =
    msg.type === 'text' ? msg.content.slice(0, 80) : `[${msg.type}]`;
  replyBar.style.display = 'flex';
  msgInput.focus();
}

function cancelReply() {
  replyingTo = null;
  replyBar.style.display = 'none';
}

// ── Typing bar ──
function updateTypingBar() {
  const names = [...typersSet];
  if (names.length === 0) { typingContent.style.display = 'none'; typingText.textContent = ''; return; }
  typingContent.style.display = 'flex';
  if (names.length === 1)      typingText.textContent = `${names[0]} is typing`;
  else if (names.length === 2) typingText.textContent = `${names[0]} and ${names[1]} are typing`;
  else                         typingText.textContent = `${names[0]}, ${names[1]} and ${names.length - 2} more are typing`;
}

// ── Render helpers ──
function appendMessage(msg, animate) {
  if (msg.deleted) {
    const div = document.createElement('div');
    div.className = 'msg-group msg-deleted';
    div.innerHTML = `
      <div class="avatar sm" style="background:${msg.sender.color}">${escHtml(msg.sender.initials)}</div>
      <div class="msg-body"><div class="msg-deleted-text">🚫 Message deleted</div></div>`;
    messagesEl.appendChild(div);
    return;
  }

  const div = document.createElement('div');
  div.className = 'msg-group' + (animate ? ' msg-in' : '');
  div.dataset.id = msg.id;
  const time = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const isMine = msg.sender.id === ME.id;

  // Reply quote
  let replyQuote = '';
  if (msg.replyTo) {
    const preview = msg.replyTo.type === 'text'
      ? escHtml(msg.replyTo.content.slice(0, 80))
      : `[${msg.replyTo.type}]`;
    replyQuote = `
      <div class="msg-reply-quote" data-reply-id="${msg.replyTo.id}">
        <span class="msg-reply-name">${escHtml(msg.replyTo.username)}</span>
        <span class="msg-reply-preview">${preview}</span>
      </div>`;
  }

  // Message content
  let content = '';
  if (msg.type === 'text') {
    content = `<div class="msg-text">${escHtml(msg.content)}</div>`;
  } else if (msg.type === 'image') {
    content = `<img class="msg-image" src="${msg.content}" alt="${escHtml(msg.filename || 'image')}" loading="lazy" onclick="openImg(this.src)">`;
  } else if (msg.type === 'audio') {
    content = `<audio class="msg-audio" src="${msg.content}" controls preload="none"></audio>`;
  } else if (msg.type === 'video') {
    content = `<video class="msg-video" src="${msg.content}" controls preload="none"></video>`;
  } else if (msg.type === 'pdf') {
    content = `
      <div class="msg-pdf">
        <div class="msg-pdf-header">
          <span>📄 ${escHtml(msg.filename || 'document.pdf')}</span>
          <span style="color:var(--muted)">${formatSize(msg.filesize || 0)}</span>
          <a href="${msg.content}" target="_blank" download class="msg-pdf-dl">⬇ Download</a>
        </div>
        <iframe class="msg-pdf-frame" src="${msg.content}" loading="lazy"></iframe>
      </div>`;
  } else {
    content = `<a class="msg-file" href="${msg.content}" target="_blank" download>📎 <span class="msg-file-name">${escHtml(msg.filename || 'file')}</span> <span style="color:var(--muted);flex-shrink:0">${formatSize(msg.filesize || 0)}</span></a>`;
  }

  // Action toolbar — reply always, delete only for own messages
  const deleteBtn = isMine
    ? `<button class="msg-action-btn msg-delete-btn" title="Delete" data-id="${msg.id}">🗑</button>`
    : '';
  const replyPreview = msg.type === 'text' ? msg.content : `[${msg.type}]`;

  div.innerHTML = `
    <div class="avatar sm" style="background:${msg.sender.color}">${escHtml(msg.sender.initials)}</div>
    <div class="msg-body">
      ${replyQuote}
      <div class="msg-meta">
        <span class="msg-author" style="color:${msg.sender.color}">${escHtml(msg.sender.username)}</span>
        <span class="msg-time">${time}</span>
        <span class="msg-actions">
          <button class="msg-action-btn msg-reply-btn" title="Reply"
            data-id="${msg.id}"
            data-username="${escHtml(msg.sender.username)}"
            data-content="${escHtml(replyPreview)}"
            data-type="${msg.type}">↩</button>
          ${deleteBtn}
        </span>
      </div>
      ${content}
    </div>`;
  messagesEl.appendChild(div);
}

// Delegated listeners for reply / delete / scroll-to-quoted
messagesEl.addEventListener('click', e => {
  // Reply button
  const replyBtn = e.target.closest('.msg-reply-btn');
  if (replyBtn) {
    setReply({
      id:       replyBtn.dataset.id,
      username: replyBtn.dataset.username,
      content:  replyBtn.dataset.content,
      type:     replyBtn.dataset.type,
    });
    return;
  }

  // Delete button
  const delBtn = e.target.closest('.msg-delete-btn');
  if (delBtn) {
    socket.emit('delete-msg', { msgId: delBtn.dataset.id, room: currentRoom });
    return;
  }

  // Click on reply quote → scroll to original message
  const quote = e.target.closest('.msg-reply-quote');
  if (quote) {
    const target = messagesEl.querySelector(`.msg-group[data-id="${quote.dataset.replyId}"]`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('msg-highlight');
      setTimeout(() => target.classList.remove('msg-highlight'), 1500);
    }
  }
});

function appendSystem(text) {
  const div = document.createElement('div');
  div.className = 'msg-system';
  div.textContent = text;
  messagesEl.appendChild(div);
  scrollBottom();
}

// Render room member count (separate from global online list)
function renderRoomMeta(users) {
  if (currentDmUser) return;
  roomTitle.textContent   = `# ${currentRoom}`;
  memberCount.textContent = `${users.length} member${users.length !== 1 ? 's' : ''}`;
}

// Render ALL connected users in the sidebar Online list
function renderOnlineList(users) {
  userList.innerHTML = users.map(u => {
    const isMe = u.id === ME.id;
    return `<li class="user-item${isMe ? ' is-me' : ''}"
        data-uid="${u.id}"
        data-username="${escHtml(u.username)}"
        data-color="${u.color}"
        data-initials="${escHtml(u.initials)}">
      <span class="dot"></span>
      <div class="avatar sm" style="background:${u.color}">${escHtml(u.initials)}</div>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(u.username)}${isMe ? ' <span style="font-size:10px;color:var(--muted)">(you)</span>' : ''}</span>
      ${isMe ? '' : '<span class="dm-hint">💬</span>'}
    </li>`;
  }).join('') || `<li style="padding:6px 14px;font-size:12px;color:var(--muted);font-style:italic">No one online</li>`;
}

// Global online-users event — fires on every connect/disconnect
socket.on('online-users', users => {
  renderOnlineList(users);
});

// Single delegated listener — survives every innerHTML rebuild
userList.addEventListener('click', e => {
  const li = e.target.closest('.user-item[data-uid]');
  if (!li || li.classList.contains('is-me')) return;
  openDm({
    id:       li.dataset.uid,
    username: li.dataset.username,
    color:    li.dataset.color,
    initials: li.dataset.initials,
  });
});

// ── Send text ──
sendBtn.addEventListener('click', sendText);
msgInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); }
});

function sendText() {
  const text = msgInput.value.trim();
  if (!text) return;
  socket.emit('message', { type: 'text', content: text, replyTo: replyingTo });
  msgInput.value = '';
  msgInput.style.height = '';
  stopTyping();
  soundSend();
  cancelReply();
}

// Auto-grow textarea
msgInput.addEventListener('input', () => {
  msgInput.style.height = 'auto';
  msgInput.style.height = Math.min(msgInput.scrollHeight, 100) + 'px';
  handleTyping();
});

// ── Typing ──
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
pdfInput.addEventListener('change',   () => uploadFile(pdfInput));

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
  if (mediaRecorder && mediaRecorder.state === 'recording') { mediaRecorder.stop(); return; }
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
      } catch (err) { alert('Upload failed: ' + err.message); }
      finally { hideUpload(); }
    };
    mediaRecorder.start();
    recordBtn.classList.add('recording');
    recordBtn.title = 'Stop recording';
  } catch { alert('Microphone access denied.'); }
});

// ── Image lightbox ──
window.openImg = src => {
  const overlay = Object.assign(document.createElement('div'), {
    style: 'position:fixed;inset:0;background:rgba(0,0,0,.9);display:flex;align-items:center;justify-content:center;z-index:999;cursor:zoom-out;padding:16px',
  });
  const img = Object.assign(document.createElement('img'), {
    src,
    style: 'max-width:100%;max-height:100%;border-radius:8px;object-fit:contain',
  });
  overlay.appendChild(img);
  overlay.onclick = () => overlay.remove();
  document.body.appendChild(overlay);
};

// ── Utilities ──
function scrollBottom() { messagesEl.scrollTop = messagesEl.scrollHeight; }

function escHtml(s) {
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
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
