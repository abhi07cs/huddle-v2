// Huddle signaling server.
// Relays WebRTC offers/answers/ICE, chat and presence between peers in a room.
// Media never touches this server (peer-to-peer mesh), so it is tiny.
// It also serves ./src over HTTP so the exact same UI works in a browser tab.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const MAX_ROOMS = Number(process.env.MAX_ROOMS) || 500; // protects a public deployment
const MAX_ROOM_SIZE = 8; // mesh topology: every peer uploads to every other peer
const ROOM_RE = /^[a-z0-9-]{3,40}$/;
const STATIC_ROOT = path.join(__dirname, '..', 'src');
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
};

function createServer({ port = 8080, host = '0.0.0.0' } = {}) {
    const rooms = new Map(); // room -> Map(id -> {ws, name, state})

    const httpServer = http.createServer((req, res) => {
        let urlPath = decodeURIComponent(req.url.split('?')[0]);
        if (urlPath === '/' || urlPath.startsWith('/r/')) urlPath = '/index.html';
        if (urlPath === '/healthz') {
            res.writeHead(200).end('ok');
            return;
        }
        const file = path.normalize(path.join(STATIC_ROOT, urlPath));
        if (!file.startsWith(STATIC_ROOT)) {
            res.writeHead(403).end();
            return;
        }
        const isInvite = req.url.startsWith('/r/');
        fs.readFile(file, (err, data) => {
            if (err) {
                res.writeHead(404).end('Not found');
                return;
            }
            // Invite links like /r/abc-defg-hij serve the app with an absolute <base> so relative asset paths still resolve.
            if (isInvite) data = Buffer.from(data.toString().replace('<head>', '<head><base href="/" />'));
            res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
            res.end(data);
        });
    });

    const wss = new WebSocketServer({ server: httpServer, maxPayload: 256 * 1024 });

    const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
    const broadcast = (room, msg, exceptId) => {
        for (const [id, p] of room.members) if (id !== exceptId) send(p.ws, msg);
    };
    const pendingList = room => [...room.pending].map(([id, p]) => ({ id, name: p.name }));
    const announceRoom = room => {
        broadcast(room, { type: 'room', hostId: room.hostId, open: room.open });
        const host = room.members.get(room.hostId);
        if (host) send(host.ws, { type: 'requests', list: pendingList(room) });
    };

    // Move a connection into the meeting proper.
    const admit = (room, code, id, ws, name) => {
        room.pending.delete(id);
        const peers = [...room.members].map(([pid, p]) => ({ id: pid, name: p.name, state: p.state }));
        const state = { audio: true, video: true, screenStreamId: null };
        const token = crypto.randomBytes(12).toString('hex'); // lets this person rejoin after a dropped connection without being asked again
        room.members.set(id, { ws, name, state, token });
        if (!room.hostId) room.hostId = id; // first person in is the host
        send(ws, { type: 'joined', id, token, peers, hostId: room.hostId, open: room.open });
        broadcast(room, { type: 'peer-joined', id, name, state }, id);
        announceRoom(room);
    };

    wss.on('connection', ws => {
        let me = null; // { code, id }
        ws.isAlive = true;
        ws.on('pong', () => (ws.isAlive = true));

        ws.on('message', raw => {
            let msg;
            try {
                msg = JSON.parse(raw);
            } catch {
                return;
            }
            if (!msg || typeof msg.type !== 'string') return;
            if (msg.type === 'ping') return send(ws, { type: 'pong' });

            if (msg.type === 'join') {
                if (me) return;
                const code = String(msg.room || '').toLowerCase();
                const name = String(msg.name || 'Guest').slice(0, 40);
                if (!ROOM_RE.test(code)) return send(ws, { type: 'error', code: 'bad-room', message: 'Invalid meeting code' });
                const existing = rooms.get(code);
                if (!existing && !msg.create) {
                    return send(ws, { type: 'error', code: 'not-found', message: 'No meeting with that code is running. Check the code, or ask the host to start it.' });
                }
                if (!existing && rooms.size >= MAX_ROOMS) return send(ws, { type: 'error', code: 'busy', message: 'The server is busy. Try again in a few minutes.' });
                const room = existing || { members: new Map(), pending: new Map(), hostId: null, open: false, recent: new Map() };
                // Returning after a dropped connection: the token proves who we were, so skip the knock and replace the stale entry.
                const token = typeof msg.token === 'string' ? msg.token : '';
                let returning = false;
                if (token && existing) {
                    for (const [oid, m] of [...room.members]) {
                        if (m.token !== token) continue;
                        room.members.delete(oid);
                        broadcast(room, { type: 'peer-left', id: oid });
                        try {
                            m.ws.terminate();
                        } catch {}
                        if (room.hostId === oid) room.hostId = null;
                        returning = true;
                    }
                    const until = room.recent?.get(token);
                    if (until && until > Date.now()) returning = true;
                    room.recent?.delete(token);
                }
                if (room.members.size >= MAX_ROOM_SIZE) return send(ws, { type: 'error', code: 'room-full', message: 'This meeting is full' });
                rooms.set(code, room);
                const id = crypto.randomBytes(6).toString('hex');
                me = { code, id };
                if (room.members.size === 0 || room.open || returning) {
                    admit(room, code, id, ws, name);
                } else {
                    // Knock: wait for the host to let this person in.
                    room.pending.set(id, { ws, name });
                    send(ws, { type: 'waiting' });
                    announceRoom(room);
                }
                return;
            }
            if (!me) return;
            const room = rooms.get(me.code);
            const member = room?.members.get(me.id);
            if (!member) return; // still waiting: can't send anything yet
            const isHost = room.hostId === me.id;

            switch (msg.type) {
                case 'signal': {
                    const target = room.members.get(msg.to);
                    if (target) send(target.ws, { type: 'signal', from: me.id, data: msg.data });
                    break;
                }
                case 'state': {
                    const st = {
                        audio: !!msg.audio,
                        video: !!msg.video,
                        screenStreamId: typeof msg.screenStreamId === 'string' ? msg.screenStreamId.slice(0, 80) : null,
                    };
                    member.state = st;
                    broadcast(room, { type: 'peer-state', id: me.id, state: st }, me.id);
                    break;
                }
                case 'chat': {
                    const text = String(msg.text || '').slice(0, 2000);
                    if (!text.trim()) break;
                    broadcast(room, { type: 'chat', from: me.id, name: member.name, text, ts: Date.now() });
                    break;
                }
                case 'admit': {
                    const w = isHost && room.pending.get(msg.id);
                    if (!w) break;
                    if (room.members.size >= MAX_ROOM_SIZE) {
                        send(w.ws, { type: 'error', code: 'room-full', message: 'This meeting is full' });
                        room.pending.delete(msg.id);
                        announceRoom(room);
                        break;
                    }
                    admit(room, me.code, msg.id, w.ws, w.name);
                    break;
                }
                case 'deny': {
                    const w = isHost && room.pending.get(msg.id);
                    if (!w) break;
                    room.pending.delete(msg.id);
                    send(w.ws, { type: 'denied' });
                    announceRoom(room);
                    break;
                }
                case 'set-open': // host toggles "ask to join" off/on; turning it off admits everyone waiting
                    if (!isHost) break;
                    room.open = !!msg.open;
                    if (room.open) for (const [id, w] of [...room.pending]) if (room.members.size < MAX_ROOM_SIZE) admit(room, me.code, id, w.ws, w.name);
                    announceRoom(room);
                    break;
            }
        });

        ws.on('close', () => {
            if (!me) return;
            const room = rooms.get(me.code);
            if (!room) return;
            if (room.pending.delete(me.id)) return announceRoom(room);
            const gone = room.members.get(me.id);
            if (!room.members.delete(me.id)) return;
            if (gone?.token && room.recent) {
                const now = Date.now();
                for (const [t, until] of room.recent) if (until < now) room.recent.delete(t);
                room.recent.set(gone.token, now + 120000); // may rejoin within 2 minutes without asking the host again
            }
            broadcast(room, { type: 'peer-left', id: me.id });
            if (room.hostId === me.id) {
                room.hostId = room.members.keys().next().value || null; // oldest remaining member inherits host
                if (!room.hostId && room.pending.size) {
                    // Everyone left while people were waiting: the first waiter starts the meeting.
                    const [id, w] = room.pending.entries().next().value;
                    admit(room, me.code, id, w.ws, w.name);
                }
            }
            if (room.members.size === 0 && room.pending.size === 0) rooms.delete(me.code);
            else announceRoom(room);
        });
    });

    // Drop dead connections (laptop lid closed, network lost).
    const heartbeat = setInterval(() => {
        for (const ws of wss.clients) {
            if (!ws.isAlive) {
                ws.terminate();
                continue;
            }
            ws.isAlive = false;
            ws.ping();
        }
    }, 20000);
    wss.on('close', () => clearInterval(heartbeat));

    return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
            resolve({
                port: httpServer.address().port,
                rooms,
                close: () =>
                    new Promise(r => {
                        clearInterval(heartbeat);
                        for (const ws of wss.clients) ws.terminate();
                        wss.close(() => httpServer.close(r));
                    }),
            });
        });
    });
}

module.exports = { createServer, MAX_ROOM_SIZE };

if (require.main === module) {
    const port = Number(process.env.PORT) || 8080;
    createServer({ port }).then(s => console.log(`Huddle signaling + web UI on http://localhost:${s.port}`));
}
