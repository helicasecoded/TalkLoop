const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const ADMIN_KEY = process.env.ADMIN_KEY; // Set this in Render's Environment

app.get('/', (q, r) => r.sendFile(path.join(__dirname, 'index.html')));
app.get('/admin', (q, r) => r.sendFile(path.join(__dirname, 'admin.html')));

// Everything stays in RAM and is cleared on restart
let queue = [];
const banned = new Set(), strikes = new Map(), reported = new Map();
const ipOf = s => (s.handshake.headers['x-forwarded-for'] || s.handshake.address).split(',')[0].trim();

function unpair(s) {
  queue = queue.filter(u => u !== s);
  const p = s.partner;
  s.partner = null;
  if (p) { p.partner = null; p.emit('left'); }
}

io.on('connection', s => {
  const { key } = s.handshake.auth;
  if (key) {
    if (!ADMIN_KEY || key !== ADMIN_KEY) return s.disconnect();
    s.join('admins');
    s.on('ban', id => {
      const ip = reported.get(id);
      if (!ip) return;
      banned.add(ip);
      for (const u of io.sockets.sockets.values())
        if (!u.rooms.has('admins') && ipOf(u) === ip) { u.emit('banned'); u.disconnect(); }
    });
    return;
  }
  const ip = ipOf(s);
  if (banned.has(ip)) { s.emit('banned'); return s.disconnect(); }

  s.on('stop', () => unpair(s));
  s.on('next', d => {
    unpair(s);
    s.did = String(d?.did || s.id).slice(0, 40);
    s.blocked = new Set(Array.isArray(d?.blocked) ? d.blocked.slice(-200) : []);
    s.mode = d?.mode === 'text' ? 'text' : 'video';
    s.me = ['male', 'female', 'other'].includes(d?.me) ? d.me : 'other';
    s.want = ['male', 'female', 'any'].includes(d?.want) ? d.want : 'any';
    const fits = (a, b) => !a.blocked.has(b.did) && a.mode === b.mode && (a.want === 'any' || a.want === b.me);
    const i = queue.findIndex(u => u.connected && fits(s, u) && fits(u, s));
    if (i >= 0) {
      const p = queue.splice(i, 1)[0];
      s.partner = p; p.partner = s;
      s.emit('matched', true, p.did); p.emit('matched', false, s.did);
    } else queue.push(s);
  });
  s.on('signal', d => s.partner?.emit('signal', d));
  s.on('msg', t => s.partner?.emit('msg', String(t).slice(0, 500)));
  s.on('report', d => {
    const p = s.partner;
    if (!p) return;
    const img = typeof d?.img === 'string' && d.img.startsWith('data:image/jpeg;base64,') ? d.img : null;
    const auto = !!d?.auto;
    const reason = d?.reason === 'gender' ? 'Fake gender' : 'Nudity / abuse';
    const chat = Array.isArray(d?.chat) ? d.chat.slice(-10).map(t => String(t).slice(0, 500)) : [];
    reported.set(p.id, ipOf(p));
    io.to('admins').emit('flag', { id: p.id, auto, reason, img, chat }); // the image is not saved
    unpair(s);
    s.emit('left');
    if (auto) {
      const n = (strikes.get(ipOf(p)) || 0) + 1;
      strikes.set(ipOf(p), n);
      if (n >= 3) { banned.add(ipOf(p)); p.emit('banned'); p.disconnect(); }
    }
  });
  s.on('disconnect', () => unpair(s));
});

server.listen(process.env.PORT || 3000, () => console.log('Running'));
