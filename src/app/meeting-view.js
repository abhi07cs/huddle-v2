import { html, css, LitElement } from '../assets/lit-core-2.7.4.min.js';
import { icon } from './icons.js';
import { inviteText, inviteLink } from './rtc.js';
import { copyText } from './clipboard.js';
import { ACTIONS, loadShortcuts, saveShortcuts, defaults, comboFromEvent, isAcceptable, runWindowAction } from './shortcuts.js';
import './video-tile.js';

const fmt = s => {
    const h = Math.floor(s / 3600),
        m = Math.floor((s % 3600) / 60),
        sec = s % 60;
    return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(sec).padStart(2, '0')}`;
};

export class MeetingView extends LitElement {
    static properties = {
        client: { attribute: false },
        room: { type: String },
        selfName: { type: String },
        inviteServer: { type: String },
        shareable: { type: Boolean },
        sharedServer: { type: String },
        tunnel: { type: String },
        tunnelError: { type: String },
        tick: { state: true }, // bumped whenever the client's state changes so we re-render
        panel: { state: true }, // null | 'chat' | 'people'
        messages: { state: true },
        unread: { state: true },
        pinned: { state: true },
        stripHidden: { state: true }, // collapse the participant strip while someone is presenting
        sources: { state: true }, // screen picker sources (Electron)
        showSettings: { state: true },
        devices: { state: true },
        toasts: { state: true },
        elapsed: { state: true },
        copied: { state: true },
        shortcuts: { state: true },
        showShortcuts: { state: true },
        capturing: { state: true }, // action id whose new shortcut is being recorded
        vw: { state: true }, // viewport width, for responsive layout
        hidden: { state: true }, // this window is excluded from other apps' screen capture
    };

    static styles = css`
        :host {
            display: flex;
            flex-direction: column;
            height: 100%;
            position: relative;
        }
        .main {
            position: relative; /* narrow windows overlay the side panel inside this area, never over the control bar */
            flex: 1;
            min-height: 0;
            display: flex;
            gap: 12px;
            padding: 12px 12px 0;
        }
        .stage {
            position: relative;
            flex: 1;
            min-width: 0;
            min-height: 0;
            display: grid;
            gap: 10px;
        }
        .stage.spotlight {
            grid-template-columns: minmax(0, 1fr) 220px;
        }
        .stage.spotlight.nostrip {
            grid-template-columns: minmax(0, 1fr);
        }
        .strip-toggle {
            position: absolute;
            bottom: 10px;
            right: 240px; /* just left of the 220px participants strip (+10px gap +10px inset) */
            z-index: 5;
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 6px 12px;
            border: 1px solid var(--border);
            border-radius: 999px;
            background: var(--surface-3);
            color: var(--text);
            font: inherit;
            font-size: 12px;
            cursor: pointer;
            opacity: 0.92;
        }
        .strip-toggle:hover {
            opacity: 1;
        }
        .stage.nostrip .strip-toggle {
            right: 10px;
        }
        .strip {
            display: flex;
            flex-direction: column;
            gap: 10px;
            overflow-y: auto;
            min-height: 0;
        }
        .strip video-tile {
            aspect-ratio: 16/9;
            flex: none;
        }
        .stage.grid video-tile {
            min-height: 0;
        }
        video-tile {
            cursor: pointer;
        }
        @media (max-width: 760px) {
            .stage.spotlight {
                grid-template-columns: 1fr;
                grid-template-rows: minmax(0, 1fr) 110px;
            }
            .stage.spotlight.nostrip {
                grid-template-rows: minmax(0, 1fr);
            }
            .strip-toggle {
                right: 10px;
                bottom: 120px; /* above the 110px strip */
            }
            .stage.nostrip .strip-toggle {
                bottom: 10px;
            }
            .strip {
                flex-direction: row;
                overflow-x: auto;
                overflow-y: hidden;
            }
            .strip video-tile {
                height: 100%;
            }
        }
        .reconnect-banner {
            position: absolute;
            top: 12px;
            left: 50%;
            transform: translateX(-50%);
            z-index: 20;
            padding: 8px 16px;
            border-radius: 999px;
            background: #b45309;
            color: #fff;
            font-size: 13px;
            font-weight: 600;
            box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
        }
        .hidden-pill {
            position: absolute;
            top: 16px;
            right: 16px;
            z-index: 6;
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 5px 10px;
            border-radius: 999px;
            background: var(--surface-3);
            color: var(--text);
            font-size: 12px;
        }
        .requests {
            position: absolute;
            top: 64px;
            left: 50%;
            transform: translateX(-50%);
            z-index: 25;
            display: flex;
            flex-direction: column;
            gap: 8px;
            width: min(420px, calc(100% - 24px));
        }
        .request {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 12px 14px;
            border-radius: 14px;
            background: var(--surface);
            border: 1px solid var(--border);
            box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
        }
        .request .who {
            flex: 1;
            font-size: 14px;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .request .who small {
            display: block;
            color: var(--muted);
            font-size: 12px;
        }
        .pbtn {
            padding: 8px 14px;
            border-radius: 10px;
            border: 1px solid var(--border);
            background: transparent;
            color: var(--text);
            font: inherit;
            font-size: 13px;
            cursor: pointer;
        }
        .pbtn.primary {
            background: var(--accent);
            border-color: var(--accent);
            color: #0b1020;
            font-weight: 600;
        }
        .access {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 10px 16px;
            border-bottom: 1px solid var(--border);
            font-size: 13px;
        }
        .access small {
            display: block;
            color: var(--muted);
        }
        .sect {
            padding: 10px 16px 2px;
            font-size: 12px;
            text-transform: uppercase;
            letter-spacing: 0.06em;
            color: var(--muted);
        }
        .present-banner {
            position: absolute;
            top: 20px;
            left: 50%;
            transform: translateX(-50%);
            z-index: 5;
            display: flex;
            align-items: center;
            gap: 12px;
            padding: 8px 8px 8px 16px;
            border-radius: 999px;
            background: var(--accent);
            color: #0b1020;
            font-size: 14px;
            font-weight: 500;
            box-shadow: 0 6px 24px rgba(0, 0, 0, 0.4);
        }
        .present-banner button {
            border: 0;
            border-radius: 999px;
            padding: 6px 14px;
            background: #0b1020;
            color: #fff;
            cursor: pointer;
            font: inherit;
            font-size: 13px;
        }
        aside {
            width: 340px;
            flex: none;
            background: var(--surface);
            border: 1px solid var(--border);
            border-radius: 14px;
            display: flex;
            flex-direction: column;
            min-height: 0;
        }
        @media (max-width: 760px) {
            aside {
                position: absolute;
                inset: 0;
                width: auto;
                z-index: 10;
            }
        }
        aside header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 14px 16px;
            font-weight: 600;
            border-bottom: 1px solid var(--border);
        }
        .icon-btn {
            background: none;
            border: 0;
            color: var(--muted);
            cursor: pointer;
            display: grid;
            place-items: center;
            padding: 4px;
            border-radius: 8px;
        }
        .icon-btn:hover {
            color: var(--text);
            background: var(--surface-2);
        }
        .msgs {
            flex: 1;
            overflow-y: auto;
            padding: 12px 16px;
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        .msg .meta {
            font-size: 12px;
            color: var(--muted);
            margin-bottom: 2px;
        }
        .msg .body {
            font-size: 14px;
            line-height: 1.4;
            white-space: pre-wrap;
            overflow-wrap: anywhere;
        }
        .msg.sys {
            text-align: center;
            font-size: 12px;
            color: var(--muted);
        }
        .empty {
            margin: auto;
            color: var(--muted);
            font-size: 13px;
            text-align: center;
        }
        form {
            display: flex;
            gap: 8px;
            padding: 12px;
            border-top: 1px solid var(--border);
        }
        form input {
            flex: 1;
            min-width: 0;
            padding: 10px 12px;
            border-radius: 10px;
            border: 1px solid var(--border);
            background: var(--surface-2);
            color: var(--text);
            font: inherit;
            outline: none;
        }
        form input:focus {
            border-color: var(--accent);
        }
        form button {
            width: 40px;
            border-radius: 10px;
            border: 0;
            background: var(--accent);
            color: #0b1020;
            cursor: pointer;
            display: grid;
            place-items: center;
        }
        .person {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 10px 16px;
        }
        .person .dot {
            width: 32px;
            height: 32px;
            border-radius: 50%;
            display: grid;
            place-items: center;
            font-weight: 600;
            font-size: 14px;
            color: #fff;
            background: var(--surface-3);
        }
        .person .nm {
            flex: 1;
            font-size: 14px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .person .st {
            display: flex;
            gap: 6px;
            color: var(--muted);
        }
        .person .st .bad {
            color: var(--danger);
        }
        .bar {
            display: grid;
            grid-template-columns: 1fr auto 1fr;
            align-items: center;
            padding: 12px 20px;
            gap: 12px;
        }
        .info {
            display: flex;
            align-items: center;
            gap: 10px;
            font-size: 14px;
            color: var(--text);
            min-width: 0;
        }
        .info .code {
            color: var(--muted);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .info .sep {
            color: var(--border);
        }
        .controls {
            display: flex;
            gap: 10px;
            align-items: center;
        }
        .right {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
        }
        .cbtn {
            position: relative;
            width: 48px;
            height: 48px;
            border-radius: 50%;
            border: 0;
            background: var(--surface-3);
            color: var(--text);
            cursor: pointer;
            display: grid;
            place-items: center;
            transition: background 0.12s;
        }
        .cbtn:hover {
            background: #3a4252;
        }
        .cbtn.off {
            background: var(--danger);
            color: #fff;
        }
        .cbtn.on {
            background: var(--accent);
            color: #0b1020;
        }
        .cbtn.leave {
            width: 64px;
            border-radius: 24px;
            background: var(--danger);
            color: #fff;
        }
        .badge {
            position: absolute;
            top: -2px;
            right: -2px;
            min-width: 18px;
            height: 18px;
            padding: 0 5px;
            border-radius: 9px;
            background: var(--accent);
            color: #0b1020;
            font-size: 11px;
            font-weight: 700;
            display: grid;
            place-items: center;
        }
        @media (max-width: 860px) {
            .bar {
                grid-template-columns: 1fr;
                justify-items: center;
                padding: 8px 12px 10px;
                gap: 6px;
            }
            .info {
                order: 2;
                font-size: 12px;
            }
            .controls,
            .right {
                flex-wrap: wrap;
                justify-content: center;
            }
            .controls {
                order: 0;
            }
            .right {
                order: 1;
                display: flex;
            }
        }
        @media (max-width: 560px) {
            .cbtn {
                width: 40px;
                height: 40px;
            }
            .cbtn.leave {
                width: 52px;
            }
            .controls,
            .right {
                gap: 6px;
            }
            .main {
                padding: 8px 8px 0;
                gap: 8px;
            }
        }
        @media (max-height: 480px) {
            .bar {
                padding: 4px 10px 6px;
            }
            .cbtn {
                width: 38px;
                height: 38px;
            }
        }
        .srow {
            display: grid;
            grid-template-columns: 1fr auto;
            gap: 12px;
            align-items: center;
            padding: 10px 0;
            border-bottom: 1px solid var(--border);
        }
        .srow.head {
            font-size: 12px;
            letter-spacing: 0.08em;
            color: var(--muted);
            padding-top: 0;
        }
        .srow small {
            display: block;
            color: var(--muted);
            font-size: 12px;
            margin-top: 2px;
        }
        .key {
            min-width: 120px;
            padding: 8px 12px;
            border-radius: 8px;
            border: 1px solid var(--border);
            background: var(--surface-2);
            color: var(--text);
            font: 600 13px ui-monospace, Consolas, monospace;
            cursor: pointer;
        }
        .key:hover {
            border-color: var(--accent);
        }
        .key.cap {
            border-color: var(--accent);
            color: var(--accent);
        }
        .toasts {
            position: absolute;
            top: 16px;
            left: 16px;
            display: flex;
            flex-direction: column;
            gap: 8px;
            z-index: 20;
            pointer-events: none;
        }
        .toast {
            background: var(--surface-3);
            padding: 8px 14px;
            border-radius: 10px;
            font-size: 13px;
            box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
        }
        .scrim {
            position: absolute;
            inset: 0;
            background: rgba(5, 7, 10, 0.6);
            display: grid;
            place-items: center;
            z-index: 30;
            padding: 20px;
        }
        .modal {
            width: min(640px, 100%);
            max-height: 100%;
            overflow: auto;
            background: var(--surface);
            border: 1px solid var(--border);
            border-radius: 16px;
            padding: 20px;
        }
        .modal h2 {
            margin: 0 0 14px;
            font-size: 18px;
            display: flex;
            justify-content: space-between;
            align-items: center;
        }
        .modal h3 {
            font-size: 12px;
            text-transform: uppercase;
            letter-spacing: 0.06em;
            color: var(--muted);
            margin: 16px 0 8px;
        }
        .sources {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
            gap: 10px;
        }
        .src {
            background: var(--surface-2);
            border: 2px solid transparent;
            border-radius: 10px;
            padding: 8px;
            cursor: pointer;
            text-align: left;
            color: var(--text);
            font: inherit;
        }
        .src:hover {
            border-color: var(--accent);
        }
        .src img {
            width: 100%;
            aspect-ratio: 16/10;
            object-fit: contain;
            background: #000;
            border-radius: 6px;
            display: block;
        }
        .src span {
            display: block;
            margin-top: 6px;
            font-size: 12px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .modal label {
            display: block;
            font-size: 12px;
            color: var(--muted);
            margin: 12px 0 4px;
        }
        .modal select {
            width: 100%;
            padding: 10px 12px;
            border-radius: 10px;
            border: 1px solid var(--border);
            background: var(--surface-2);
            color: var(--text);
            font: inherit;
        }
    `;

    constructor() {
        super();
        this.messages = [];
        this.unread = 0;
        this.panel = null;
        this.pinned = null;
        this.stripHidden = false;
        this.sources = null;
        this.toasts = [];
        this.elapsed = 0;
        this.tick = 0;
        this._onKey = this._onKey.bind(this);
        this.shortcuts = loadShortcuts();
        this.vw = window.innerWidth;
    }

    connectedCallback() {
        super.connectedCallback();
        const c = this.client;
        this._bump = () => this.tick++;
        c.addEventListener('peers', this._bump);
        c.addEventListener('local', this._bump);
        this._onChat = e => {
            this.messages = [...this.messages, e.detail];
            if (this.panel !== 'chat' && !e.detail.self) this.unread++;
            if (this.panel !== 'chat' && !e.detail.self) this._toast(`${e.detail.name}: ${e.detail.text.slice(0, 60)}`);
        };
        this._onSystem = e => {
            this.messages = [...this.messages, { system: true, text: e.detail.text, ts: Date.now() }];
            this._toast(e.detail.text, e.detail.important ? 9000 : 3500);
        };
        this._onRequests = e => {
            this.tick++;
            if (e.detail.fresh.length) {
                this._ding();
                this._toast(`${e.detail.fresh.map(r => r.name).join(', ')} wants to join`);
            }
        };
        c.addEventListener('requests', this._onRequests);
        c.addEventListener('room', this._bump);
        c.addEventListener('reconnecting', this._bump);
        c.addEventListener('reconnected', this._bump);
        c.addEventListener('chat', this._onChat);
        c.addEventListener('system', this._onSystem);
        window.huddle?.getConfig().then(cfg => (this.hidden = !!cfg.hideFromCapture));
        try {
            // Weaker laptops (4 or fewer cores) start in low-power mode unless the user chose otherwise.
            const q = localStorage.getItem('huddle.quality') || ((navigator.hardwareConcurrency || 8) <= 4 ? 'low' : 'auto');
            if (q === 'low') c.setQuality('low');
        } catch {}
        this._started = Date.now();
        this._clock = setInterval(() => (this.elapsed = Math.floor((Date.now() - this._started) / 1000)), 1000);
        window.addEventListener('keydown', this._onKey);
        this._ro = new ResizeObserver(() => (this.vw = this.clientWidth));
        this._ro.observe(this);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        const c = this.client;
        c.removeEventListener('peers', this._bump);
        c.removeEventListener('local', this._bump);
        c.removeEventListener('chat', this._onChat);
        c.removeEventListener('requests', this._onRequests);
        c.removeEventListener('room', this._bump);
        c.removeEventListener('reconnecting', this._bump);
        c.removeEventListener('reconnected', this._bump);
        c.removeEventListener('system', this._onSystem);
        clearInterval(this._clock);
        window.removeEventListener('keydown', this._onKey);
        this._ro?.disconnect();
    }

    willUpdate(changed) {
        if (changed.has('tunnel') && this.tunnel === 'ready') this._toast('Internet invite ready. Copy it again and send it to anyone, on any network.', 7000);
        if (changed.has('tunnel') && this.tunnel === 'failed') this._toast(`Couldn't set up internet access (${this.tunnelError}). Your invite works on the same Wi-Fi only.`, 12000);
    }

    updated(changed) {
        if (changed.has('messages') || changed.has('panel')) {
            const el = this.renderRoot.querySelector('.msgs');
            if (el) el.scrollTop = el.scrollHeight;
        }
    }

    _onKey(e) {
        const combo = comboFromEvent(e);
        if (!combo) return;
        if (this.capturing) {
            // Recording a new shortcut for an action.
            e.preventDefault();
            e.stopPropagation();
            if (combo === 'Esc') return (this.capturing = null);
            if (!isAcceptable(combo)) return this._toast('Use Ctrl or Alt with a key, or an F-key.');
            const clash = ACTIONS.find(a => a.id !== this.capturing && this.shortcuts[a.id] === combo);
            if (clash) return this._toast(`${combo} is already used by "${clash.label}".`);
            this.shortcuts = { ...this.shortcuts, [this.capturing]: combo };
            saveShortcuts(this.shortcuts);
            this.capturing = null;
            return;
        }
        if (combo === 'Esc' && this.showShortcuts) return (this.showShortcuts = false);
        const id = ACTIONS.find(a => this.shortcuts[a.id] === combo)?.id;
        if (!id) return;
        e.preventDefault();
        this._run(id);
    }

    _run(id) {
        if (runWindowAction(id)) return;
        switch (id) {
            case 'mic': return this._toggleMic();
            case 'camera': return this._toggleCam();
            case 'share': return this._toggleShare();
            case 'chat': return this._openPanel('chat');
            case 'people': return this._openPanel('people');
            case 'invite': return this._copy();
            case 'lowpower': return this._setQuality(this.client.quality === 'low' ? 'auto' : 'low');
            case 'fullscreen': return this._toggleFullscreen();
            case 'shortcuts': return (this.showShortcuts = !this.showShortcuts);
        }
    }

    async _toggleFullscreen() {
        if (window.huddle?.toggleFullscreen) return window.huddle.toggleFullscreen();
        if (document.fullscreenElement) document.exitFullscreen();
        else document.documentElement.requestFullscreen?.().catch(() => {});
    }

    _toast(text, ms = 3500) {
        const t = { id: Math.random(), text };
        this.toasts = [...this.toasts.slice(-3), t];
        setTimeout(() => (this.toasts = this.toasts.filter(x => x !== t)), ms);
    }

    _ding() {
        try {
            const ctx = (this._ac ||= new AudioContext());
            const o = ctx.createOscillator();
            const g = ctx.createGain();
            o.frequency.value = 880;
            g.gain.setValueAtTime(0.0001, ctx.currentTime);
            g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
            o.connect(g).connect(ctx.destination);
            o.start();
            o.stop(ctx.currentTime + 0.4);
        } catch {}
    }

    // ---------- actions ----------
    _toggleMic() {
        this.client.setAudio(!this.client.audioOn);
        this.tick++;
    }
    async _toggleCam() {
        const p = this.client.setVideo(!this.client.videoOn);
        this.tick++;
        try {
            await p; // off = camera released; on = camera reopened
        } catch (e) {
            this._toast(`Couldn't turn the camera on (${e.name || 'error'}). Is another app using it?`);
        }
        this.tick++;
    }

    async _toggleShare() {
        const c = this.client;
        if (c.screenStream) return c.stopScreenShare();
        const bridge = window.huddle;
        if (bridge?.isElectron) {
            const r = await bridge.getScreenSources();
            if (r.error) return this._toast(r.error);
            this.sources = r.sources;
        } else {
            this._startShare();
        }
    }

    async _startShare(sourceId) {
        this.sources = null;
        try {
            if (sourceId) await window.huddle.chooseScreenSource(sourceId);
            const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 20 }, width: { max: 1920 }, height: { max: 1080 } }, audio: true });
            this.client.startScreenShare(stream);
        } catch (e) {
            if (e.name !== 'NotAllowedError' && e.name !== 'AbortError') this._toast(`Couldn't share screen: ${e.message}`);
        }
    }

    async _toggleHidden() {
        const r = await window.huddle.setHideFromCapture(!this.hidden);
        this.hidden = r.on;
        this._toast(r.warning || (r.on ? "Huddle is now hidden from other apps' screen sharing and screenshots." : 'Huddle is visible to screen sharing again.'));
    }

    _openPanel(name) {
        this.panel = this.panel === name ? null : name;
        if (this.panel === 'chat') this.unread = 0;
    }

    _send(e) {
        e.preventDefault();
        const input = e.target.elements.text;
        const text = input.value.trim();
        if (!text) return;
        this.client.sendChat(text);
        input.value = '';
    }

    async _copy() {
        // Copy the full meeting link (works in a browser and pastes into the app's Join box too).
        const link = inviteLink(this.inviteServer || this.client.serverUrl, this.room);
        if (await copyText(link)) {
            this.copied = true;
            this._toast(this.shareable ? 'Meeting link copied. Send it to the people you want to talk to.' : 'Meeting link copied. It only works for people on the same Wi-Fi/network. For internet calls, deploy the server (see README).');
            setTimeout(() => (this.copied = false), 1800);
        } else {
            this._toast("Couldn't copy the link. Select the code at the top and copy it by hand.");
        }
    }

    async _openSettings() {
        const all = await navigator.mediaDevices.enumerateDevices();
        this.devices = { mics: all.filter(d => d.kind === 'audioinput'), cams: all.filter(d => d.kind === 'videoinput') };
        this.showSettings = true;
    }

    async _setQuality(q) {
        try {
            localStorage.setItem('huddle.quality', q);
        } catch {}
        await this.client.setQuality(q);
        this.tick++;
        this._toast(q === 'low' ? 'Low power mode on: smaller picture, less CPU.' : 'Automatic quality.');
    }

    async _switch(kind, id) {
        try {
            await this.client.switchDevice(kind, id);
        } catch (e) {
            this._toast(`Couldn't switch device: ${e.message}`);
        }
    }

    // ---------- model ----------
    _people() {
        const c = this.client;
        const selfHasVideo = c.camStream.getVideoTracks().length > 0;
        const cams = [{ id: 'self', name: this.selfName, self: true, stream: c.camStream, audioOn: c.audioOn, videoOn: c.videoOn && selfHasVideo }];
        const screens = [];
        for (const p of c.peers.values()) {
            const sid = p.state.screenStreamId;
            const cam = [...p.streams.values()].find(s => s.id !== sid);
            cams.push({
                id: p.id,
                name: p.name,
                stream: cam,
                audioOn: p.state.audio,
                videoOn: p.state.video && !!cam?.getVideoTracks().length,
                connection: p.connectionState,
            });
            const scr = sid && p.streams.get(sid);
            if (scr) screens.push({ id: `screen:${p.id}`, name: p.name, stream: scr, screen: true });
        }
        return { cams, screens };
    }

    _tile(t, extra = '') {
        return html`<video-tile
            .stream=${t.stream}
            .name=${t.name}
            ?self=${t.self}
            ?screen=${t.screen}
            .audioOn=${t.audioOn ?? true}
            .videoOn=${t.videoOn ?? true}
            .connection=${t.connection}
            ?lowPower=${this.client.quality === 'low'}
            title="Click to ${this.pinned === t.id ? 'unpin' : 'pin'}"
            @click=${() => (this.pinned = this.pinned === t.id ? null : t.id)}
            style=${extra}
        ></video-tile>`;
    }

    _stage() {
        const { cams, screens } = this._people();
        const all = [...screens, ...cams];
        const focus = all.find(t => t.id === this.pinned) || screens[0];
        if (focus) {
            const rest = all.filter(t => t !== focus);
            const hide = this.stripHidden;
            return html`<div class="stage spotlight ${hide ? 'nostrip' : ''}">
                ${this._tile(focus)}
                ${hide ? '' : html`<div class="strip">${rest.map(t => this._tile(t))}</div>`}
                <button class="strip-toggle" title=${hide ? 'Show participant videos' : 'Hide participant videos'} @click=${() => (this.stripHidden = !hide)}>
                    ${hide ? `Show participants (${rest.length})` : 'Hide participants'}
                </button>
            </div>`;
        }
        const n = cams.length;
        let cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
        if (this.vw < 560) cols = 1; // phone-width window: stack tiles
        else if (this.vw < 900) cols = Math.min(cols, 2);
        const rows = Math.ceil(n / cols);
        return html`<div class="stage grid" style="grid-template-columns:repeat(${cols},minmax(0,1fr));grid-template-rows:repeat(${rows},minmax(0,1fr))">
            ${cams.map(t => this._tile(t))}
        </div>`;
    }

    _panel() {
        if (!this.panel) return '';
        if (this.panel === 'chat') {
            return html`<aside>
                <header>In-call messages <button class="icon-btn" @click=${() => (this.panel = null)}>${icon('x', 18)}</button></header>
                <div class="msgs">
                    ${this.messages.length ? '' : html`<div class="empty">Messages are only visible to people in the call and disappear when it ends.</div>`}
                    ${this.messages.map(m =>
                        m.system
                            ? html`<div class="msg sys">${m.text}</div>`
                            : html`<div class="msg">
                                  <div class="meta">${m.self ? 'You' : m.name} · ${new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
                                  <div class="body">${m.text}</div>
                              </div>`
                    )}
                </div>
                <form @submit=${this._send}>
                    <input name="text" placeholder="Send a message" autocomplete="off" maxlength="2000" />
                    <button type="submit" title="Send">${icon('send', 18)}</button>
                </form>
            </aside>`;
        }
        const { cams } = this._people();
        return html`<aside>
            <header>People (${cams.length}) <button class="icon-btn" @click=${() => (this.panel = null)}>${icon('x', 18)}</button></header>
            ${this.client.isHost
                ? html`<div class="access">
                      <div>Ask to join<small>${this.client.open ? 'Anyone with the link can enter' : 'You approve each person'}</small></div>
                      <button class="pbtn" @click=${() => this.client.setOpen(!this.client.open)}>${this.client.open ? 'Turn on' : 'Turn off'}</button>
                  </div>`
                : ''}
            <div style="overflow:auto;padding:6px 0">
                ${this.client.isHost && this.client.requests.length
                    ? html`<div class="sect">Waiting to join</div>
                          ${this.client.requests.map(
                              r => html`<div class="person">
                                  <div class="dot">${r.name.charAt(0).toUpperCase()}</div>
                                  <div class="nm">${r.name}</div>
                                  <button class="pbtn" @click=${() => this.client.deny(r.id)}>Deny</button>
                                  <button class="pbtn primary" @click=${() => this.client.admit(r.id)}>Admit</button>
                              </div>`
                          )}
                          <div class="sect">In the meeting</div>`
                    : ''}
                ${cams.map(
                    t => html`<div class="person">
                        <div class="dot">${t.name.charAt(0).toUpperCase()}</div>
                        <div class="nm">${t.name}${t.self ? ' (You)' : ''}${t.self ? (this.client.isHost ? ' · Host' : '') : this.client.hostId === t.id ? ' · Host' : ''}</div>
                        <div class="st">
                            ${this.client.peers.get(t.id)?.state.screenStreamId || (t.self && this.client.screenStream) ? icon('screen', 16) : ''}
                            <span class=${t.audioOn ? '' : 'bad'}>${icon(t.audioOn ? 'mic' : 'micOff', 16)}</span>
                            <span class=${t.videoOn ? '' : 'bad'}>${icon(t.videoOn ? 'video' : 'videoOff', 16)}</span>
                        </div>
                    </div>`
                )}
            </div>
        </aside>`;
    }

    render() {
        const c = this.client;
        const sharing = !!c.screenStream;
        const micOn = c.audioOn && c.camStream.getAudioTracks().length > 0;
        const camOn = c.videoOn && c.camStream.getVideoTracks().length > 0;
        return html`
            ${this.client.reconnecting ? html`<div class="reconnect-banner">Connection lost. Reconnecting…</div>` : ''}
            ${this.hidden ? html`<div class="hidden-pill">${icon('eyeOff', 14)} Hidden from screen sharing</div>` : ''}
            ${sharing
                ? html`<div class="present-banner">You're presenting to everyone <button @click=${() => c.stopScreenShare()}>Stop</button></div>`
                : ''}
            ${c.isHost && c.requests.length
                ? html`<div class="requests">
                      ${c.requests.map(
                          r => html`<div class="request">
                              <div class="who">${r.name}<small>wants to join this meeting</small></div>
                              <button class="pbtn" @click=${() => c.deny(r.id)}>Deny</button>
                              <button class="pbtn primary" @click=${() => c.admit(r.id)}>Admit</button>
                          </div>`
                      )}
                  </div>`
                : ''}
            <div class="toasts">${this.toasts.map(t => html`<div class="toast">${t.text}</div>`)}</div>
            <div class="main">${this._stage()} ${this._panel()}</div>
            <div class="bar">
                <div class="info">
                    <span>${fmt(this.elapsed)}</span><span class="sep">|</span><span class="code" title="Meeting invite">${inviteText(this.inviteServer || this.client.serverUrl, this.room, this.sharedServer)}</span>
                    ${this.tunnel === 'pending' ? html`<span class="code">· setting up internet access…</span>` : ''}
                    <button class="icon-btn" title="Copy meeting link" @click=${this._copy}>${icon(this.copied ? 'check' : 'copy', 18)}</button>
                </div>
                <div class="controls">
                    <button class="cbtn ${micOn ? '' : 'off'}" title="Microphone (Ctrl+D)" @click=${this._toggleMic}>${icon(micOn ? 'mic' : 'micOff')}</button>
                    <button class="cbtn ${camOn ? '' : 'off'}" title="Camera (Ctrl+E)" @click=${this._toggleCam}>${icon(camOn ? 'video' : 'videoOff')}</button>
                    <button class="cbtn ${sharing ? 'on' : ''}" title=${sharing ? 'Stop presenting' : 'Present screen'} @click=${this._toggleShare}>
                        ${icon(sharing ? 'screenStop' : 'screen')}
                    </button>
                    <button class="cbtn" title="Devices &amp; quality" @click=${this._openSettings}>${icon('settings')}</button>
                    <button class="cbtn" title="Keyboard shortcuts" @click=${() => (this.showShortcuts = true)}>${icon('keyboard')}</button>
                    <button class="cbtn leave" title="Leave call" @click=${() => this.dispatchEvent(new CustomEvent('leave'))}>${icon('phoneOff')}</button>
                </div>
                <div class="right">
                    ${window.huddle?.isElectron
                        ? html`<button
                              class="cbtn ${this.hidden ? 'on' : ''}"
                              title=${this.hidden ? 'Hidden from screen sharing (click to show)' : 'Hide this window from screen sharing'}
                              @click=${this._toggleHidden}
                          >
                              ${icon(this.hidden ? 'eyeOff' : 'eye')}
                          </button>`
                        : ''}
                    <button class="cbtn ${this.panel === 'people' ? 'on' : ''}" title="People" @click=${() => this._openPanel('people')}>
                        ${icon('users')}${c.isHost && c.requests.length ? html`<span class="badge">${c.requests.length}</span>` : ''}
                    </button>
                    <button class="cbtn ${this.panel === 'chat' ? 'on' : ''}" title="Chat" @click=${() => this._openPanel('chat')}>
                        ${icon('chat')}${this.unread ? html`<span class="badge">${this.unread}</span>` : ''}
                    </button>
                </div>
            </div>

            ${this.sources
                ? html`<div class="scrim" @click=${e => e.target === e.currentTarget && (this.sources = null)}>
                      <div class="modal">
                          <h2>Choose what to share <button class="icon-btn" @click=${() => (this.sources = null)}>${icon('x', 18)}</button></h2>
                          ${[
                              ['Screens', this.sources.filter(s => s.isScreen)],
                              ['Windows', this.sources.filter(s => !s.isScreen)],
                          ].map(([title, list]) =>
                              list.length
                                  ? html`<h3>${title}</h3>
                                        <div class="sources">
                                            ${list.map(s => html`<button class="src" @click=${() => this._startShare(s.id)}><img src=${s.thumbnail} alt="" /><span>${s.name}</span></button>`)}
                                        </div>`
                                  : ''
                          )}
                      </div>
                  </div>`
                : ''}
            ${this.showShortcuts
                ? html`<div class="scrim" @click=${e => e.target === e.currentTarget && ((this.showShortcuts = false), (this.capturing = null))}>
                      <div class="modal" style="width:min(560px,100%)">
                          <h2>Keyboard Shortcuts <button class="icon-btn" @click=${() => ((this.showShortcuts = false), (this.capturing = null))}>${icon('x', 18)}</button></h2>
                          <div class="srow head"><span>ACTION</span><span>SHORTCUT</span></div>
                          ${ACTIONS.map(
                              a => html`<div class="srow">
                                  <div>${a.label}<small>${a.desc}</small></div>
                                  <button class="key ${this.capturing === a.id ? 'cap' : ''}" @click=${() => (this.capturing = this.capturing === a.id ? null : a.id)}>
                                      ${this.capturing === a.id ? 'Press keys…' : this.shortcuts[a.id]}
                                  </button>
                              </div>`
                          )}
                          <div style="margin-top:14px;display:flex;gap:10px;align-items:center">
                              <button class="pbtn" @click=${() => ((this.shortcuts = defaults()), saveShortcuts(this.shortcuts), (this.capturing = null))}>Reset to Defaults</button>
                              <small style="color:var(--muted)">Click a shortcut, then press the new keys. Esc cancels.</small>
                          </div>
                      </div>
                  </div>`
                : ''}
            ${this.showSettings
                ? html`<div class="scrim" @click=${e => e.target === e.currentTarget && (this.showSettings = false)}>
                      <div class="modal" style="width:min(460px,100%)">
                          <h2>Devices <button class="icon-btn" @click=${() => (this.showSettings = false)}>${icon('x', 18)}</button></h2>
                          <label>Microphone</label>
                          <select @change=${e => this._switch('audio', e.target.value)}>
                              ${this.devices.mics.map(d => html`<option value=${d.deviceId} ?selected=${d.deviceId === c.camStream.getAudioTracks()[0]?.getSettings().deviceId}>${d.label || 'Microphone'}</option>`)}
                          </select>
                          <label>Video quality</label>
                          <select @change=${e => this._setQuality(e.target.value)}>
                              <option value="auto" ?selected=${c.quality !== 'low'}>Automatic (best picture)</option>
                              <option value="low" ?selected=${c.quality === 'low'}>Low power (cooler laptop, smaller picture)</option>
                          </select>
                          <label>Camera</label>
                          <select @change=${e => this._switch('video', e.target.value)}>
                              ${this.devices.cams.map(d => html`<option value=${d.deviceId} ?selected=${d.deviceId === (c.camStream.getVideoTracks()[0]?.getSettings().deviceId || c.camDeviceId)}>${d.label || 'Camera'}</option>`)}
                          </select>
                      </div>
                  </div>`
                : ''}
        `;
    }
}
customElements.define('meeting-view', MeetingView);
