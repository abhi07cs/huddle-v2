// MeetingClient: signaling + a WebRTC peer-to-peer mesh.
//
// Every participant holds one RTCPeerConnection per other participant.
// Renegotiation (e.g. when screen share starts) uses the "perfect negotiation"
// pattern so both sides can offer at once without deadlocking.

const DEFAULT_ICE = [{ urls: 'stun:stun.l.google.com:19302' }];

export const MEDIA_CONSTRAINTS = {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: { width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { ideal: 24, max: 30 } }, // 540p/24fps looks fine in a tile and costs far less CPU than 720p/30
};

/** Ask for mic + camera, degrading gracefully (no camera? audio only. Neither? join as viewer). */
export async function getLocalMedia({ audioDeviceId, videoDeviceId, camera = true } = {}) {
    const audio = audioDeviceId ? { ...MEDIA_CONSTRAINTS.audio, deviceId: { exact: audioDeviceId } } : MEDIA_CONSTRAINTS.audio;
    const video = videoDeviceId ? { ...MEDIA_CONSTRAINTS.video, deviceId: { exact: videoDeviceId } } : MEDIA_CONSTRAINTS.video;
    // camera:false = camera is switched off, so never open it (keeps the camera light off and the device free for other apps).
    const attempts = camera ? [{ audio, video }, { audio, video: false }, { audio: false, video }] : [{ audio, video: false }];
    let lastError;
    for (const c of attempts) {
        try {
            return { stream: await navigator.mediaDevices.getUserMedia(c), error: null };
        } catch (e) {
            lastError = e;
        }
    }
    return { stream: new MediaStream(), error: lastError };
}

/** Prefer H.264 for camera video when available: laptops usually encode/decode it in hardware (cool and quiet).
 *  The full codec list is kept as a fallback, so peers without H.264 still negotiate VP8/VP9. */
function preferH264(tx) {
    try {
        const caps = RTCRtpSender.getCapabilities('video');
        if (!caps || !tx?.setCodecPreferences) return;
        const h264 = caps.codecs.filter(c => /h264/i.test(c.mimeType));
        const rest = caps.codecs.filter(c => !/h264/i.test(c.mimeType));
        if (h264.length) tx.setCodecPreferences([...h264, ...rest]);
    } catch {}
}

/** More people = every participant uploads to everyone, so step quality down to keep CPU and bandwidth sane. */
function cameraProfile(participants, quality = 'auto') {
    if (quality === 'low') return { bps: 350_000, fps: 15, scale: 1 }; // capture is already 360p in low-power mode
    if (participants <= 2) return { bps: 1_200_000, fps: 24, scale: 1 };
    if (participants <= 4) return { bps: 500_000, fps: 20, scale: 1.5 };
    return { bps: 250_000, fps: 15, scale: 2 };
}

export class MeetingClient extends EventTarget {
    constructor({ serverUrl, room, name, iceServers, camStream, create = false, camDeviceId = null }) {
        super();
        this.create = create; // true only for "New meeting"
        this.serverUrl = serverUrl;
        this.room = room;
        this.name = name;
        this.iceServers = iceServers?.length ? iceServers : DEFAULT_ICE;
        this.camStream = camStream; // our mic+camera stream (may be empty)
        this.camDeviceId = camDeviceId || camStream.getVideoTracks()[0]?.getSettings().deviceId || null; // remembered so we can reopen the same camera
        this._camOp = Promise.resolve(); // camera on/off requests run one at a time
        this.screenStream = null;
        this.screenSenders = new Map(); // peerId -> RTCRtpSender[]
        this.peers = new Map(); // id -> peer record
        this.id = null;
        this.audioOn = camStream.getAudioTracks().some(t => t.enabled);
        this.videoOn = camStream.getVideoTracks().some(t => t.enabled);
        this.closed = false;
        this.reconnecting = false;
        this.token = null; // issued by the server; lets us rejoin after a dropped connection
        this.hostId = null;
        this.quality = 'auto'; // 'auto' | 'low' (low power: 360p, 15 fps, no speaking detection)
        this.open = false; // false = host must approve joiners
        this.requests = []; // people waiting to be let in (host only)
    }

    get isHost() {
        return !!this.id && this.hostId === this.id;
    }

    // ---------- connection ----------
    connect() {
        return new Promise((resolve, reject) => {
            let settled = false;
            const ws = (this.ws = new WebSocket(this.serverUrl));
            ws.onopen = () => this._send({ type: 'join', room: this.room, name: this.name, create: this.create || this.reconnecting, token: this.token });
            ws.onerror = () => {
                if (!settled) {
                    settled = true;
                    reject(new Error(`Could not reach the meeting server at ${this.serverUrl}`));
                }
            };
            ws.onclose = () => {
                if (this.ws !== ws) return; // an old, replaced connection
                this._stopHeartbeat();
                if (!settled) {
                    settled = true;
                    reject(new Error('Connection to the meeting server closed'));
                } else if (!this.closed) {
                    this._reconnect(); // dropped mid-call: try to get back in instead of ending the call
                }
            };
            ws.onmessage = async ev => {
                this.lastMsgAt = Date.now();
                const msg = JSON.parse(ev.data);
                if (msg.type === 'pong') return (this.serverPongs = true); // this server answers heartbeats
                if (msg.type === 'error' && !settled) {
                    settled = true;
                    this.closed = true;
                    ws.close();
                    return reject(Object.assign(new Error(msg.message), { code: msg.code || 'server' }));
                }
                if (msg.type === 'waiting' && !settled) return this._emit('waiting');
                if (msg.type === 'denied' && !settled) {
                    settled = true;
                    this.closed = true;
                    ws.close();
                    return reject(Object.assign(new Error('The host declined your request to join.'), { code: 'denied' }));
                }
                if (msg.type === 'joined' && !settled) {
                    settled = true;
                    this.id = msg.id;
                    this.token = msg.token || this.token;
                    this.hostId = msg.hostId;
                    this.open = msg.open;
                    for (const p of msg.peers) this._addPeer(p).initiator = true;
                    // We are the newcomer: open a connection to everyone already here.
                    for (const p of this.peers.values()) this._ensurePc(p);
                    this._startHeartbeat(ws);
                    this._emit('peers');
                    return resolve(msg);
                }
                this._onMessage(msg);
            };
        });
    }

    /** Keep-alive. Proxies (Render, Cloudflare) close WebSockets that look idle, and they don't count protocol-level
     *  pings, so we send a tiny real message every 15 s. If the server goes quiet for 40 s the link is dead: reconnect. */
    _startHeartbeat(ws) {
        this._stopHeartbeat();
        this.lastMsgAt = Date.now();
        this._hb = setInterval(() => {
            if (this.ws !== ws || ws.readyState !== 1) return;
            if (this.serverPongs && Date.now() - this.lastMsgAt > 40000) return ws.close(); // dead link -> onclose -> reconnect
            this._send({ type: 'ping' });
        }, 15000);
    }

    _stopHeartbeat() {
        clearInterval(this._hb);
        this._hb = null;
    }

    /** Connection to the meeting server dropped during a call. Rejoin the same room with our token (no host approval needed). */
    async _reconnect() {
        if (this.reconnecting || this.closed) return;
        this.reconnecting = true;
        // The other side rebuilds its connection to us when we rejoin, so start fresh here too (screen share stays on).
        for (const p of this.peers.values()) this._closePeer(p);
        this.peers.clear();
        this._emit('peers');
        this._emit('reconnecting');
        const t0 = Date.now();
        for (let attempt = 0; !this.closed && Date.now() - t0 < 90000; attempt++) {
            await new Promise(r => setTimeout(r, Math.min(1000 * 2 ** attempt, 5000)));
            if (this.closed) break;
            try {
                const ws0 = this.ws;
                const timer = setTimeout(() => this.ws !== ws0 && this.ws?.readyState === 0 && this.ws.close(), 15000); // don't hang on a server that is still starting up
                await this.connect();
                clearTimeout(timer);
                this.reconnecting = false;
                this._broadcastState();
                this._emit('reconnected');
                this._emit('system', { text: 'Reconnected' });
                return;
            } catch (e) {
                if (e.code === 'denied' || e.code === 'room-full' || e.code === 'bad-room') break;
            }
        }
        this.reconnecting = false;
        if (!this.closed) {
            this._teardown();
            this._emit('closed', { reason: 'Lost connection to the meeting server' });
        }
    }

    _send(msg) {
        if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg));
    }
    _emit(type, detail) {
        this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    _onMessage(msg) {
        switch (msg.type) {
            case 'peer-joined':
                this._addPeer(msg);
                setTimeout(() => this._tuneSenders(), 1500); // the newcomer will offer to us; we create our pc when that arrives
                this._emit('peers');
                this._emit('system', { text: `${msg.name} joined` });
                break;
            case 'peer-left': {
                const p = this.peers.get(msg.id);
                if (!p) break;
                this._closePeer(p);
                this.peers.delete(msg.id);
                this._tuneSenders();
                this._emit('peers');
                this._emit('system', { text: `${p.name} left` });
                break;
            }
            case 'room':
                this.hostId = msg.hostId;
                this.open = msg.open;
                if (!this.isHost) this.requests = [];
                this._emit('room');
                this._emit('peers');
                break;
            case 'requests': {
                const known = new Set(this.requests.map(r => r.id));
                const fresh = msg.list.filter(r => !known.has(r.id));
                this.requests = msg.list;
                this._emit('requests', { fresh });
                break;
            }
            case 'peer-state': {
                const p = this.peers.get(msg.id);
                if (p) {
                    p.state = msg.state;
                    this._emit('peers');
                }
                break;
            }
            case 'signal':
                this._onSignal(msg.from, msg.data);
                break;
            case 'chat':
                this._emit('chat', { ...msg, self: msg.from === this.id });
                break;
        }
    }

    // ---------- peers ----------
    _addPeer({ id, name, state }) {
        const p = {
            id,
            name,
            state: state || { audio: true, video: true, screenStreamId: null },
            pc: null,
            polite: false,
            makingOffer: false,
            ignoreOffer: false,
            streams: new Map(), // streamId -> MediaStream
            connectionState: 'new',
        };
        this.peers.set(id, p);
        return p;
    }

    _ensurePc(p) {
        if (p.pc) return p.pc;
        const pc = (p.pc = new RTCPeerConnection({ iceServers: this.iceServers }));
        p.polite = this.id < p.id; // deterministic tie-break for offer collisions in later renegotiations

        // Only the newcomer (initiator) creates the first offer. Fixed audio + video transceivers tied to our camera
        // stream mean muting/switching devices never needs renegotiation, even if we joined without a camera.
        // Existing participants are the answerer: they attach their camera to the transceivers created by the
        // newcomer's offer (see _bindCamera). Creating their own beforehand makes the two sides glare.
        if (p.initiator) {
            const msid = { streams: [this.camStream] };
            p.audioTx = pc.addTransceiver('audio', { direction: 'sendrecv', ...msid });
            p.videoTx = pc.addTransceiver('video', { direction: 'sendrecv', ...msid });
            p.audioTx.sender.replaceTrack(this.camStream.getAudioTracks()[0] || null);
            p.videoTx.sender.replaceTrack(this.camStream.getVideoTracks()[0] || null);
            preferH264(p.videoTx);
            // If a screen share is already running, new joiners get it too.
            if (this.screenStream) this._attachScreen(p);
        }

        pc.onicecandidate = e => e.candidate && this._send({ type: 'signal', to: p.id, data: { candidate: e.candidate } });
        pc.onnegotiationneeded = async () => {
            try {
                p.makingOffer = true;
                await pc.setLocalDescription();
                this._send({ type: 'signal', to: p.id, data: { description: pc.localDescription } });
            } catch (e) {
                console.error('negotiation failed', e);
            } finally {
                p.makingOffer = false;
            }
        };
        pc.ontrack = ({ track, streams }) => {
            const stream = streams[0];
            if (!stream) return;
            p.streams.set(stream.id, stream);
            const prune = () => {
                if (stream.getTracks().length === 0) p.streams.delete(stream.id);
                this._emit('peers');
            };
            stream.onremovetrack = prune;
            track.onended = prune;
            this._emit('peers');
        };
        pc.onconnectionstatechange = () => {
            p.connectionState = pc.connectionState;
            clearTimeout(p.stuckTimer);
            if (pc.connectionState !== 'connected' && pc.connectionState !== 'closed') {
                // Signaling works but media can't flow: almost always a firewall/router blocking direct (UDP) traffic.
                p.stuckTimer = setTimeout(() => {
                    if (p.pc && p.pc.connectionState !== 'connected') {
                        this._emit('system', {
                            text: `Can't connect video/audio with ${p.name}. A firewall or router may be blocking it: allow Huddle in Windows Firewall (Private and Public), or use a TURN server.`,
                            important: true,
                        });
                    }
                }, 12000);
            }
            if (pc.connectionState === 'failed') pc.restartIce();
            if (pc.connectionState === 'connected') this._tuneSenders();
            this._emit('peers');
        };
        return pc;
    }

    /** Handle signaling messages strictly one at a time per peer, so an ICE candidate can never overtake its offer. */
    _onSignal(fromId, data) {
        const p = this.peers.get(fromId);
        if (!p) return;
        p.queue = (p.queue || Promise.resolve()).then(() => this._handleSignal(p, data)).catch(e => console.error('signal error', e));
    }

    /** Answerer side: point our mic/camera at the transceivers the newcomer's offer created. */
    async _bindCamera(p) {
        const jobs = [];
        for (const tx of p.pc.getTransceivers()) {
            const kind = tx.receiver.track.kind;
            const slot = kind === 'audio' ? 'audioTx' : 'videoTx';
            if (p[slot]) continue; // first audio + first video m-line are always the camera pair
            p[slot] = tx;
            tx.direction = 'sendrecv';
            tx.sender.setStreams(this.camStream);
            if (kind === 'video') preferH264(tx);
            jobs.push(tx.sender.replaceTrack((kind === 'audio' ? this.camStream.getAudioTracks() : this.camStream.getVideoTracks())[0] || null));
        }
        await Promise.all(jobs);
    }

    async _handleSignal(p, { description, candidate }) {
        const pc = this._ensurePc(p);
        if (!pc || pc.signalingState === 'closed') return;
        if (description) {
            const collision = description.type === 'offer' && (p.makingOffer || pc.signalingState !== 'stable');
            p.ignoreOffer = !p.polite && collision;
            if (p.ignoreOffer) return;
            await pc.setRemoteDescription(description);
            if (description.type === 'offer') {
                const first = !p.audioTx;
                if (first) await this._bindCamera(p);
                await pc.setLocalDescription();
                this._send({ type: 'signal', to: p.id, data: { description: pc.localDescription } });
                if (first && this.screenStream) this._attachScreen(p);
            }
        } else if (candidate) {
            try {
                await pc.addIceCandidate(candidate);
            } catch (e) {
                if (!p.ignoreOffer) throw e;
            }
        }
    }

    _closePeer(p) {
        clearTimeout(p.stuckTimer);
        try {
            p.pc?.close();
        } catch {}
        p.pc = null;
        p.streams.clear();
    }

    _tuneSenders() {
        const { bps, fps, scale } = cameraProfile(this.peers.size + 1, this.quality);
        for (const p of this.peers.values()) {
            const sender = p.videoTx?.sender;
            if (!sender?.track || p.pc?.connectionState === 'closed') continue;
            const params = sender.getParameters();
            const e = params.encodings?.[0];
            if (!e || (e.maxBitrate === bps && e.maxFramerate === fps && (e.scaleResolutionDownBy || 1) === scale)) continue;
            Object.assign(e, { maxBitrate: bps, maxFramerate: fps, scaleResolutionDownBy: scale });
            sender.setParameters(params).catch(() => {});
        }
    }

    // ---------- local controls ----------
    _broadcastState() {
        this._send({ type: 'state', audio: this.audioOn, video: this.videoOn, screenStreamId: this.screenStream?.id || null });
    }

    setAudio(on) {
        this.audioOn = on;
        this.camStream.getAudioTracks().forEach(t => (t.enabled = on));
        this._broadcastState();
    }

    /** Turn the camera on or off. Off really releases the camera (its light goes out and other apps can use it);
     *  on opens it again. Throws if the camera can't be opened. */
    setVideo(on) {
        this.videoOn = on;
        const run = this._camOp.then(() => (on ? this._openCamera() : this._closeCamera()));
        this._camOp = run.catch(() => {});
        return run
            .catch(e => {
                this.videoOn = false;
                throw e;
            })
            .finally(() => {
                this._broadcastState();
                this._emit('local');
            });
    }

    _closeCamera() {
        for (const t of this.camStream.getVideoTracks()) {
            this.camDeviceId = t.getSettings().deviceId || this.camDeviceId;
            this.camStream.removeTrack(t);
            t.stop(); // this is what releases the camera hardware
        }
        for (const p of this.peers.values()) p.videoTx?.sender.replaceTrack(null).catch(() => {});
    }

    async _openCamera() {
        if (this.camStream.getVideoTracks().length) return; // already open
        const id = this.camDeviceId;
        const video = id ? { ...MEDIA_CONSTRAINTS.video, deviceId: { ideal: id } } : MEDIA_CONSTRAINTS.video;
        const fresh = await navigator.mediaDevices.getUserMedia({ video });
        const track = fresh.getVideoTracks()[0];
        if (!this.videoOn || this.closed) {
            track.stop(); // switched off again (or left) while the camera was starting
            return;
        }
        this.camDeviceId = track.getSettings().deviceId || id;
        this.camStream.addTrack(track);
        if (this.quality === 'low') await track.applyConstraints({ width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15, max: 15 } }).catch(() => {});
        await Promise.all([...this.peers.values()].map(p => p.videoTx?.sender.replaceTrack(track).catch(() => {})));
        this._tuneSenders();
    }

    /** Low-power mode: smaller, slower camera picture so the laptop stays cool. */
    async setQuality(q) {
        this.quality = q === 'low' ? 'low' : 'auto';
        const track = this.camStream.getVideoTracks()[0];
        try {
            await track?.applyConstraints(
                this.quality === 'low' ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15, max: 15 } } : MEDIA_CONSTRAINTS.video
            );
        } catch {}
        this._tuneSenders();
        this._emit('local');
    }

    /** Swap mic or camera while in the call. kind: 'audio' | 'video' */
    async switchDevice(kind, deviceId) {
        if (kind === 'video' && !this.camStream.getVideoTracks().length) {
            this.camDeviceId = deviceId; // camera is off: remember the choice, don't open the camera
            this._emit('local');
            return;
        }
        const constraints = kind === 'audio' ? { audio: { ...MEDIA_CONSTRAINTS.audio, deviceId: { exact: deviceId } } } : { video: { ...MEDIA_CONSTRAINTS.video, deviceId: { exact: deviceId } } };
        const fresh = await navigator.mediaDevices.getUserMedia(constraints);
        const track = kind === 'audio' ? fresh.getAudioTracks()[0] : fresh.getVideoTracks()[0];
        if (kind === 'video') this.camDeviceId = deviceId;
        track.enabled = kind === 'audio' ? this.audioOn : this.videoOn;
        const old = kind === 'audio' ? this.camStream.getAudioTracks() : this.camStream.getVideoTracks();
        old.forEach(t => {
            this.camStream.removeTrack(t);
            t.stop();
        });
        this.camStream.addTrack(track);
        for (const p of this.peers.values()) (kind === 'audio' ? p.audioTx : p.videoTx)?.sender.replaceTrack(track);
        this._emit('local');
    }

    /** Begin sharing a MediaStream from getDisplayMedia(). */
    startScreenShare(stream) {
        if (this.screenStream) this.stopScreenShare();
        this.screenStream = stream;
        const vt = stream.getVideoTracks()[0];
        if (vt) {
            vt.contentHint = 'detail'; // favour sharp text over frame rate
            vt.addEventListener('ended', () => this.stopScreenShare()); // user clicked the OS "stop sharing" button
        }
        for (const p of this.peers.values()) if (p.pc) this._attachScreen(p);
        this._broadcastState();
        this._emit('local');
    }

    _attachScreen(p) {
        // Explicit transceivers so a screen track can never hijack the camera's video transceiver.
        const senders = this.screenStream
            .getTracks()
            .map(t => p.pc.addTransceiver(t, { direction: 'sendonly', streams: [this.screenStream] }).sender);
        this.screenSenders.set(p.id, senders);
        for (const s of senders) {
            if (s.track.kind !== 'video') continue;
            const params = s.getParameters();
            params.encodings = params.encodings?.length ? params.encodings : [{}];
            params.encodings[0].maxBitrate = 1_500_000;
            params.encodings[0].maxFramerate = 15; // slides and documents don't need 30 fps
            params.degradationPreference = 'maintain-resolution';
            s.setParameters(params).catch(() => {});
        }
    }

    stopScreenShare() {
        if (!this.screenStream) return;
        const stream = this.screenStream;
        this.screenStream = null;
        stream.getTracks().forEach(t => t.stop());
        for (const p of this.peers.values()) {
            for (const s of this.screenSenders.get(p.id) || []) {
                try {
                    p.pc?.removeTrack(s);
                } catch {}
            }
        }
        this.screenSenders.clear();
        this._broadcastState();
        this._emit('local');
    }

    admit(id) {
        this._send({ type: 'admit', id });
    }
    deny(id) {
        this._send({ type: 'deny', id });
    }
    setOpen(open) {
        this._send({ type: 'set-open', open: !!open });
    }

    sendChat(text) {
        this._send({ type: 'chat', text });
    }

    leave() {
        this.closed = true;
        this._stopHeartbeat();
        this._teardown();
        this.ws?.close();
    }

    _teardown() {
        this.screenStream?.getTracks().forEach(t => t.stop());
        this.screenStream = null;
        for (const p of this.peers.values()) this._closePeer(p);
        this.peers.clear();
    }
}

/** Generates a Meet-style code, e.g. "kqf-mwzp-dxa". */
export function newRoomCode() {
    const abc = 'abcdefghijkmnpqrstuvwxyz';
    const pick = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => abc[b % abc.length]).join('');
    return `${pick(3)}-${pick(4)}-${pick(3)}`;
}

/** Accepts any of:
 *   "192.168.1.5:8080/abc-defg-hij"          (short invite: host address + code)
 *   "meet.example.com/abc-defg-hij"
 *   "https://host/r/abc-defg-hij"            (full link)
 *   "abc-defg-hij"                           (bare code: only works with the server already configured)
 *  The invite carries the meeting server's address, so the joiner needs no setup. */
export function parseInvite(input) {
    let s = String(input ?? '').trim();
    const url = s.match(/(?:https?|wss?):\/\/[^\s<>"')]+/i); // a link buried in pasted text ("Join: https://… thanks")
    if (url) s = url[0].replace(/[.,;]+$/, '');
    else {
        s = s.replace(/^[\s"'`<([]+|[\s"'`>)\].,;]+$/g, ''); // stray quotes/brackets/punctuation around a pasted code
        const spaced = s.match(/^([a-z0-9]{3})[\s-]+([a-z0-9]{4})[\s-]+([a-z0-9]{3})$/i); // "abc defg hij" or "abc-defg hij"
        if (spaced) s = `${spaced[1]}-${spaced[2]}-${spaced[3]}`;
    }
    const full = s.match(/^(https?|wss?):\/\/([^/\s]+)\/(?:r\/)?([a-z0-9-]{3,40})\/?(?:[?#].*)?$/i);
    if (full) {
        const secure = /^(https|wss)$/i.test(full[1]);
        return { room: full[3].toLowerCase(), serverUrl: `${secure ? 'wss' : 'ws'}://${full[2]}` };
    }
    const short = s.match(/^([a-z0-9.-]+(?::\d+)?)\/(?:r\/)?([a-z0-9-]{3,40})\/?$/i);
    if (short && /[.:]|^localhost$/i.test(short[1])) {
        const host = short[1];
        const hostname = host.split(':')[0];
        const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(hostname);
        const local = isPrivateHost(`ws://${host}`);
        // Named public hosts without a port are assumed to be behind HTTPS (wss); IPs, LAN names and explicit ports use ws.
        const secure = !isIp && !local && !host.includes(':');
        return { room: short[2].toLowerCase(), serverUrl: `${secure ? 'wss' : 'ws'}://${host}` };
    }
    // Bare meeting code: the app's own configured server is used, so the code alone is enough.
    return /^[a-z0-9-]{3,40}$/i.test(s) ? { room: s.toLowerCase(), serverUrl: null } : null;
}

/** What to show/copy as the invite. If everyone's app already points at the same shared server (the one shipped in
 *  huddle.config.json), the invite is just the short code, like Google Meet. */
export function inviteText(serverUrl, room, sharedServerUrl) {
    try {
        if (sharedServerUrl && new URL(serverUrl).host === new URL(sharedServerUrl).host) return room;
    } catch {}
    return shortInvite(serverUrl, room);
}

/** Wake a sleeping free-tier server (Render sleeps after ~15 min idle; the first request can take up to a minute). */
export async function wakeServer(serverUrl, { totalMs = 70000, onWaiting } = {}) {
    const u = new URL(serverUrl);
    if (/^(localhost|127\.|10\.|192\.168\.)/.test(u.hostname)) return true; // local servers don't sleep
    const url = `${u.protocol === 'wss:' ? 'https' : 'http'}://${u.host}/healthz`;
    const t0 = Date.now();
    let told = false;
    while (Date.now() - t0 < totalMs) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 8000);
        try {
            await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: ctl.signal }); // opaque response is fine: we only need it reachable
            clearTimeout(timer);
            return true;
        } catch {
            clearTimeout(timer);
            if (!told && Date.now() - t0 > 3000) (told = true), onWaiting?.();
            await new Promise(r => setTimeout(r, 1500));
        }
    }
    return false;
}

/** Short, paste-able invite: "192.168.1.5:8080/abc-defg-hij". */
export function shortInvite(serverUrl, room) {
    return `${new URL(serverUrl).host}/${room}`;
}

export function inviteLink(serverUrl, room) {
    const u = new URL(serverUrl);
    return `${u.protocol === 'wss:' ? 'https' : 'http'}://${u.host}/r/${room}`;
}

/** True when a server address only works for people on the same machine/network. */
export function isPrivateHost(serverUrl) {
    const h = new URL(serverUrl).hostname;
    return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(h) || h.endsWith('.local');
}

export function normalizeRoomCode(input) {
    const m = String(input).trim().match(/(?:\/r\/)?([a-z0-9-]{3,40})\/?$/i);
    return m ? m[1].toLowerCase() : '';
}
