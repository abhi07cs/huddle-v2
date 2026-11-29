import { html, css, LitElement } from '../assets/lit-core-2.7.4.min.js';
import { MeetingClient, getLocalMedia, isPrivateHost, inviteText, wakeServer } from './rtc.js';
import './lobby-view.js';
import './meeting-view.js';
import { ACTIONS, loadShortcuts, comboFromEvent, runWindowAction, syncWindowHotkey } from './shortcuts.js';

const bridge = window.huddle; // present only inside Electron

const browserServerUrl = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

export class HuddleApp extends LitElement {
    static properties = {
        view: { state: true }, // 'lobby' | 'meeting'
        stream: { state: true },
        config: { state: true },
        error: { state: true },
        mediaError: { state: true },
        busy: { state: true },
        status: { state: true },
        waiting: { state: true }, // knocking: waiting for the host to admit us
        session: { state: true },
    };

    static styles = css`
        :host {
            display: block;
            height: 100%;
        }
        lobby-view,
        meeting-view {
            height: 100%;
        }
    `;

    constructor() {
        super();
        this.view = 'lobby';
        this.config = { serverUrl: browserServerUrl(), displayName: '', iceServers: undefined };
        const m = location.pathname.match(/^\/r\/([a-z0-9-]+)/i);
        this.initialCode = m ? m[1] : '';
    }

    async connectedCallback() {
        super.connectedCallback();
        // Window shortcuts (move / hide) also work in the lobby; inside a call, meeting-view handles them.
        this._winKey = e => {
            if (this.view === 'meeting') return;
            const combo = comboFromEvent(e);
            const map = loadShortcuts();
            const id = combo && ACTIONS.find(a => map[a.id] === combo)?.id;
            if (id && runWindowAction(id)) e.preventDefault();
        };
        window.addEventListener('keydown', this._winKey);
        syncWindowHotkey(loadShortcuts());
        if (bridge) this.config = await bridge.getConfig();
        else {
            try {
                this.config = { ...this.config, displayName: localStorage.getItem('huddle.name') || '' };
            } catch {}
        }
        await (this._mediaReady = this._acquire());
    }

    async _acquire(ids) {
        this.stream?.getTracks().forEach(t => t.stop());
        const { stream, error } = await getLocalMedia(ids);
        this.stream = stream;
        this.mediaError = error
            ? `Couldn't access your camera or microphone (${error.name}). You can still join and watch or chat.`
            : !stream.getVideoTracks().length
              ? 'No camera found. You will join with audio only.'
              : '';
    }

    async _onJoin(e) {
        await this._mediaReady; // never join before the camera/mic request has finished
        const { room, name, micOn, camOn, fromInvite, create, serverEdited } = e.detail;
        let { serverUrl } = e.detail;
        let inviteServer = serverUrl; // the address other people should use to reach this meeting
        let startedLocal = false;
        this.busy = true;
        this.error = '';
        const iceServers = this.config.iceServers;
        try {
            if (bridge) bridge.setConfig(fromInvite || !serverEdited ? { displayName: name } : { displayName: name, serverUrl });
            else localStorage.setItem('huddle.name', name);
        } catch {}
        this.stream.getAudioTracks().forEach(t => (t.enabled = micOn));
        this.stream.getVideoTracks().forEach(t => (t.enabled = camOn));
        this._cancelled = false;
        this.status = 'Connecting…';
        if (!(await wakeServer(serverUrl, { onWaiting: () => (this.status = 'Waking up the meeting server… the first connection can take up to a minute.') }))) {
            this.error = "Couldn't reach the meeting server. Check your internet connection and try again.";
            this.busy = false;
            return;
        }
        const make = url => {
            const c = new MeetingClient({ serverUrl: url, room, name, iceServers, camStream: this.stream, create });
            c.addEventListener('waiting', () => (this.waiting = true));
            this._connecting = c;
            return c;
        };
        let client = make(serverUrl);
        try {
            await client.connect();
        } catch (err) {
            if (this._cancelled) return;
            this.waiting = false;
            // Desktop app, pointing at this computer, nothing listening: start the built-in server for the user.
            if (create && !err.code && bridge && /^wss?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(serverUrl)) {
                try {
                    const local = await bridge.startLocalServer();
                    serverUrl = `ws://localhost:${local.port}`;
                    inviteServer = local.lanUrl || serverUrl;
                    startedLocal = true;
                    client = make(serverUrl);
                    await client.connect();
                } catch (err2) {
                    this.error = `Couldn't start a meeting server: ${err2.message}`;
                    this.busy = false;
                    return;
                }
            } else {
                this.error = err.code
                    ? err.message
                    : fromInvite
                      ? `${err.message}. Make sure you're on the same network as the host, or that the host's server is online.`
                      : "Couldn't find that meeting. Ask the host for the full invite (it looks like 192.168.1.5:8080/abc-defg-hij) and paste all of it.";
                this.busy = false;
                return;
            }
        }
        this.waiting = false;
        client.addEventListener('closed', ev => this._toLobby(ev.detail.reason));
        this.session = { client, room, name, inviteServer, shareable: !isPrivateHost(inviteServer), tunnel: null };
        if (bridge && create) {
            // Host of a meeting on this PC's built-in server (new or already running): give it a public address.
            const st = startedLocal ? { running: true } : await bridge.localServerStatus();
            if (st.running && /^wss?:\/\/(localhost|127\.0\.0\.1)/.test(serverUrl) && (startedLocal || new URL(serverUrl).port === String(st.port))) this._openTunnel();
        }
        this.view = 'meeting';
        this.busy = false;
        history.replaceState?.(null, '', bridge ? location.pathname : `/r/${room}`);
        document.title = `Huddle · ${room}`;
    }

    _patchSession(patch) {
        if (this.session) this.session = { ...this.session, ...patch };
    }

    /** Give the host's built-in server a public address so people on other networks can join. */
    async _openTunnel() {
        this._patchSession({ tunnel: 'pending' });
        try {
            const { url } = await bridge.startTunnel();
            this._patchSession({ inviteServer: `wss://${new URL(url).host}`, shareable: true, tunnel: 'ready' });
        } catch (e) {
            this._patchSession({ tunnel: 'failed', tunnelError: String(e.message || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '') });
        }
    }

    _onCancel() {
        this._cancelled = true;
        this._connecting?.leave();
        this.waiting = false;
        this.busy = false;
    }

    async _toLobby(error = '') {
        this.session?.client.leave();
        this.session = null;
        this.view = 'lobby';
        this.error = error;
        document.title = 'Huddle';
        await (this._mediaReady = this._acquire()); // the old stream's tracks are stopped; get a fresh preview
    }

    async _onDevice(e) {
        const { kind, deviceId } = e.detail;
        const cur = this.stream;
        await (this._mediaReady = this._acquire({
            audioDeviceId: kind === 'audio' ? deviceId : cur.getAudioTracks()[0]?.getSettings().deviceId,
            videoDeviceId: kind === 'video' ? deviceId : cur.getVideoTracks()[0]?.getSettings().deviceId,
        }));
    }

    render() {
        return this.view === 'meeting'
            ? html`<meeting-view .client=${this.session.client} .room=${this.session.room} .selfName=${this.session.name} .inviteServer=${this.session.inviteServer} .shareable=${this.session.shareable} .sharedServer=${this.config.bundledServerUrl} .tunnel=${this.session.tunnel} .tunnelError=${this.session.tunnelError} @leave=${() => this._toLobby()}></meeting-view>`
            : html`<lobby-view
                  .stream=${this.stream}
                  .config=${this.config}
                  .initialCode=${this.initialCode}
                  .error=${this.error}
                  .busy=${this.busy}
                  .waiting=${this.waiting}
                  .status=${this.status}
                  @cancel=${this._onCancel}
                  .mediaError=${this.mediaError}
                  @join=${this._onJoin}
                  @device=${this._onDevice}
              ></lobby-view>`;
    }
}
customElements.define('huddle-app', HuddleApp);
