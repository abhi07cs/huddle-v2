import { html, css, LitElement } from '../assets/lit-core-2.7.4.min.js';
import { icon } from './icons.js';
import { newRoomCode, parseInvite } from './rtc.js';
import './video-tile.js';

/** Pre-join screen: camera preview, device pickers, name, and meeting code. */
export class LobbyView extends LitElement {
    static properties = {
        stream: { attribute: false },
        config: { attribute: false },
        initialCode: { type: String },
        error: { type: String },
        busy: { type: Boolean },
        waiting: { type: Boolean },
        status: { type: String },
        mediaError: { type: String },
        micOn: { state: true },
        camOn: { type: Boolean, attribute: false },
        hasCam: { type: Boolean, attribute: false }, // a camera exists (even while it is switched off and released)
        camDeviceId: { type: String },
        name: { state: true },
        code: { state: true },
        serverUrl: { state: true },
        devices: { state: true },
        advanced: { state: true },
    };

    static styles = css`
        :host {
            display: grid;
            place-items: center;
            height: 100%;
            overflow: auto;
            padding: 24px;
        }
        .wrap {
            width: min(1040px, 100%);
            display: grid;
            grid-template-columns: minmax(0, 1.3fr) minmax(300px, 1fr);
            gap: 40px;
            align-items: center;
        }
        @media (max-width: 860px) {
            .wrap {
                grid-template-columns: 1fr;
                gap: 24px;
            }
        }
        .preview {
            position: relative;
        }
        video-tile {
            aspect-ratio: 16/9;
            width: 100%;
        }
        .toggles {
            position: absolute;
            left: 0;
            right: 0;
            bottom: 14px;
            display: flex;
            justify-content: center;
            gap: 12px;
            z-index: 2;
        }
        .round {
            width: 48px;
            height: 48px;
            border-radius: 50%;
            border: 1px solid rgba(255, 255, 255, 0.35);
            background: rgba(20, 24, 31, 0.6);
            color: #fff;
            display: grid;
            place-items: center;
            cursor: pointer;
        }
        .round.off {
            background: var(--danger);
            border-color: var(--danger);
        }
        .notice {
            margin-top: 10px;
            font-size: 13px;
            color: var(--warn);
        }
        .devices {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 10px;
            margin-top: 14px;
        }
        h1 {
            font-size: 34px;
            line-height: 1.15;
            margin: 0 0 8px;
            font-weight: 600;
            letter-spacing: -0.02em;
        }
        p.sub {
            margin: 0 0 24px;
            color: var(--muted);
        }
        label {
            display: block;
            font-size: 12px;
            color: var(--muted);
            margin-bottom: 4px;
        }
        input,
        select {
            width: 100%;
            padding: 11px 12px;
            border-radius: 10px;
            border: 1px solid var(--border);
            background: var(--surface-2);
            color: var(--text);
            font: inherit;
            outline: none;
        }
        input:focus,
        select:focus {
            border-color: var(--accent);
        }
        .field {
            margin-bottom: 14px;
        }
        .row {
            display: flex;
            gap: 10px;
        }
        button.btn {
            padding: 11px 18px;
            border-radius: 10px;
            border: 1px solid var(--border);
            background: transparent;
            color: var(--text);
            font: inherit;
            font-weight: 500;
            cursor: pointer;
            white-space: nowrap;
        }
        button.btn.primary {
            background: var(--accent);
            border-color: var(--accent);
            color: #0b1020;
        }
        button.btn:disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }
        .or {
            margin: 18px 0;
            color: var(--muted);
            font-size: 12px;
            display: flex;
            align-items: center;
            gap: 10px;
        }
        .or::before,
        .or::after {
            content: '';
            flex: 1;
            height: 1px;
            background: var(--border);
        }
        .err {
            color: var(--danger);
            font-size: 13px;
            margin: 0 0 12px;
        }
        .adv {
            color: var(--muted);
            font-size: 12px;
            cursor: pointer;
            text-decoration: underline;
            background: none;
            border: 0;
            padding: 0;
            font: inherit;
            font-size: 12px;
        }
    `;

    constructor() {
        super();
        this.micOn = true;
        this.camOn = true;
        this.name = '';
        this.code = '';
        this.devices = { mics: [], cams: [] };
        this.advanced = false;
    }

    willUpdate(changed) {
        if (changed.has('config') && this.config) {
            this.name ||= this.config.displayName || '';
            this.serverUrl = this.config.serverUrl;
        }
        if (changed.has('initialCode') && this.initialCode) this.code = this.initialCode;
        if (changed.has('stream')) this._refreshDevices();
    }

    async _refreshDevices() {
        try {
            const all = await navigator.mediaDevices.enumerateDevices();
            this.devices = { mics: all.filter(d => d.kind === 'audioinput'), cams: all.filter(d => d.kind === 'videoinput') };
        } catch {}
    }

    _applyTracks() {
        this.stream?.getAudioTracks().forEach(t => (t.enabled = this.micOn));
        this.stream?.getVideoTracks().forEach(t => (t.enabled = this.camOn));
    }

    _toggle(kind) {
        if (kind === 'mic') {
            this.micOn = !this.micOn;
            this._applyTracks();
        } else {
            this.camOn = !this.camOn;
            // the app stops the camera track when off (light goes out) and reopens it when on
            this.dispatchEvent(new CustomEvent('cam', { detail: { on: this.camOn } }));
        }
    }

    _join(code, create = false) {
        const invite = parseInvite(code);
        if (!invite) {
            this.error = 'Enter a valid meeting code (like abc-defg-hij) or a meeting link';
            return;
        }
        const { room } = invite;
        this._applyTracks();
        this.dispatchEvent(
            new CustomEvent('join', {
                detail: { room, name: this.name.trim() || 'Guest', micOn: this.micOn, camOn: this.camOn, serverUrl: invite.serverUrl || this.serverUrl, fromInvite: !!invite.serverUrl, create, serverEdited: !!this._serverEdited },
            })
        );
    }

    _selected(kind) {
        const id = this.stream?.[kind === 'audio' ? 'getAudioTracks' : 'getVideoTracks']()[0]?.getSettings().deviceId;
        return id || (kind === 'video' ? this.camDeviceId : undefined);
    }

    _device(kind, deviceId) {
        this.dispatchEvent(new CustomEvent('device', { detail: { kind, deviceId } }));
    }

    render() {
        const hasCam = this.hasCam ?? !!this.stream?.getVideoTracks().length;
        const hasMic = !!this.stream?.getAudioTracks().length;
        const { mics, cams } = this.devices;
        return html`
            <div class="wrap">
                <div>
                    <div class="preview">
                        <video-tile .stream=${this.stream} .name=${this.name || 'You'} self .audioOn=${this.micOn} .videoOn=${this.camOn && hasCam && !!this.stream?.getVideoTracks().length}></video-tile>
                        <div class="toggles">
                            <button class="round ${this.micOn && hasMic ? '' : 'off'}" title="Microphone" @click=${() => this._toggle('mic')} ?disabled=${!hasMic}>
                                ${icon(this.micOn && hasMic ? 'mic' : 'micOff')}
                            </button>
                            <button class="round ${this.camOn && hasCam ? '' : 'off'}" title="Camera" @click=${() => this._toggle('cam')} ?disabled=${!hasCam}>
                                ${icon(this.camOn && hasCam ? 'video' : 'videoOff')}
                            </button>
                        </div>
                    </div>
                    ${this.mediaError ? html`<div class="notice">${this.mediaError}</div>` : ''}
                    <div class="devices">
                        <div>
                            <label>Microphone</label>
                            <select @change=${e => this._device('audio', e.target.value)}>
                                ${mics.map(d => html`<option value=${d.deviceId} ?selected=${d.deviceId === this._selected('audio')}>${d.label || 'Microphone'}</option>`)}
                                ${mics.length ? '' : html`<option>No microphone found</option>`}
                            </select>
                        </div>
                        <div>
                            <label>Camera</label>
                            <select @change=${e => this._device('video', e.target.value)}>
                                ${cams.map(d => html`<option value=${d.deviceId} ?selected=${d.deviceId === this._selected('video')}>${d.label || 'Camera'}</option>`)}
                                ${cams.length ? '' : html`<option>No camera found</option>`}
                            </select>
                        </div>
                    </div>
                </div>

                <div>
                    ${this.waiting
                        ? html`<h1>Asking to join…</h1>
                              <p class="sub">The host has been notified. You'll join as soon as they let you in.</p>
                              <button class="btn" @click=${() => this.dispatchEvent(new CustomEvent('cancel'))}>Cancel</button>`
                        : this._form()}
                </div>
            </div>
        `;
    }

    _form() {
        return html`
                    <h1>Video calls for your team</h1>
                    <p class="sub">Audio, video and screen sharing. Start a meeting or join with a code.</p>
                    <div class="field">
                        <label>Your name</label>
                        <input .value=${this.name} @input=${e => (this.name = e.target.value)} placeholder="Jane Doe" maxlength="40" />
                    </div>
                    ${this.error ? html`<p class="err">${this.error}</p>` : ''}
                    ${this.busy && this.status ? html`<p class="sub" style="margin:0 0 12px">${this.status}</p>` : ''}
                    <button class="btn primary" style="width:100%" ?disabled=${this.busy} @click=${() => this._join(newRoomCode(), true)}>New meeting</button>
                    <div class="or">or join with a meeting code or link</div>
                    <div class="row">
                        <input
                            .value=${this.code}
                            @input=${e => {
                                this.code = e.target.value;
                                this.error = '';
                            }}
                            @keydown=${e => e.key === 'Enter' && this._join(this.code)}
                            placeholder="Meeting code (abc-defg-hij) or link"
                        />
                        <button class="btn" ?disabled=${this.busy || !this.code.trim()} @click=${() => this._join(this.code)}>Join</button>
                    </div>
                    <div style="margin-top:22px">
                        <button class="adv" @click=${() => (this.advanced = !this.advanced)}>${this.advanced ? 'Hide' : 'Server settings'}</button>
                        ${this.advanced
                            ? html`<div class="field" style="margin-top:10px">
                                  <label>Meeting server (WebSocket URL)</label>
                                  <input .value=${this.serverUrl || ''} @input=${e => ((this.serverUrl = e.target.value), (this._serverEdited = true))} placeholder="ws://localhost:8080" />
                              </div>`
                            : ''}
                    </div>
        `;
    }
}
customElements.define('lobby-view', LobbyView);
