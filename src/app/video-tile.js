import { html, css, LitElement } from '../assets/lit-core-2.7.4.min.js';
import { icon } from './icons.js';

let audioCtx;
const getAudioCtx = () => (audioCtx ||= new (window.AudioContext || window.webkitAudioContext)());

/** One participant (or one shared screen). Plays the stream, shows an avatar when the camera is off, and
 *  lights up when the person is speaking. */
export class VideoTile extends LitElement {
    static properties = {
        stream: { attribute: false },
        name: { type: String },
        self: { type: Boolean }, // local preview: muted playback + mirrored
        audioOn: { type: Boolean },
        videoOn: { type: Boolean },
        screen: { type: Boolean }, // a shared screen: contain instead of cover, no avatar
        pinned: { type: Boolean },
        speaking: { type: Boolean, reflect: true },
        connection: { type: String },
        lowPower: { type: Boolean }, // skip the speaking-indicator audio analysis
    };

    static styles = css`
        :host {
            position: relative;
            display: block;
            min-width: 0;
            min-height: 0;
            background: var(--surface-2);
            border-radius: 14px;
            overflow: hidden;
            outline: 3px solid transparent;
            outline-offset: -3px;
            transition: outline-color 0.15s;
        }
        :host([speaking]) {
            outline-color: var(--speaking);
        }
        video {
            width: 100%;
            height: 100%;
            object-fit: cover;
            display: block;
            background: #000;
        }
        video.contain {
            object-fit: contain;
        }
        video.mirror {
            transform: scaleX(-1);
        }
        video.hidden {
            visibility: hidden;
            position: absolute;
        }
        .avatar {
            position: absolute;
            inset: 0;
            display: grid;
            place-items: center;
        }
        .avatar span {
            width: clamp(56px, 28%, 120px);
            aspect-ratio: 1;
            border-radius: 50%;
            display: grid;
            place-items: center;
            font-size: clamp(24px, 4vw, 48px);
            font-weight: 600;
            color: #fff;
        }
        .label {
            position: absolute;
            left: 10px;
            bottom: 10px;
            max-width: calc(100% - 20px);
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 4px 10px 4px 8px;
            border-radius: 8px;
            background: rgba(10, 12, 16, 0.65);
            font-size: 13px;
            color: #fff;
        }
        .label .nm {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .label .off {
            color: var(--danger);
            display: flex;
        }
        .status {
            position: absolute;
            top: 10px;
            right: 10px;
            font-size: 12px;
            padding: 3px 8px;
            border-radius: 8px;
            background: rgba(10, 12, 16, 0.65);
            color: var(--muted);
        }
    `;

    constructor() {
        super();
        this.audioOn = true;
        this.videoOn = true;
        this._timer = null;
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        this._stopMeter();
    }

    updated(changed) {
        const v = this.renderRoot.querySelector('video');
        if (changed.has('lowPower') && this.hasUpdated) this._startMeter();
        if (changed.has('stream') && v && v.srcObject !== this.stream) {
            v.srcObject = this.stream || null;
            v.play?.().catch(() => {});
            this._startMeter();
        }
    }

    _startMeter() {
        this._stopMeter();
        if (this.screen || this.lowPower || !this.stream?.getAudioTracks().length) return;
        try {
            const ctx = getAudioCtx();
            const src = ctx.createMediaStreamSource(new MediaStream(this.stream.getAudioTracks()));
            const an = ctx.createAnalyser();
            an.fftSize = 256;
            src.connect(an); // analyser only; not connected to destination, so no double playback
            const buf = new Uint8Array(an.fftSize);
            let hold = 0;
            this._src = src;
            this._timer = setInterval(() => {
                if (document.hidden) return; // minimized or in the background: nothing to show
                an.getByteTimeDomainData(buf);
                let sum = 0;
                for (const b of buf) sum += (b - 128) ** 2;
                const rms = Math.sqrt(sum / buf.length) / 128;
                if (rms > 0.04 && this.audioOn) hold = 4; // ~800ms hysteresis so the ring doesn't flicker
                else hold = Math.max(0, hold - 1);
                const now = hold > 0;
                if (now !== this.speaking) this.speaking = now; // only touch the DOM when it changes
            }, 200);
        } catch {}
    }

    _stopMeter() {
        clearInterval(this._timer);
        try {
            this._src?.disconnect();
        } catch {}
        this.speaking = false;
    }

    _hue() {
        let h = 0;
        for (const c of this.name || '?') h = (h * 31 + c.charCodeAt(0)) % 360;
        return h;
    }

    render() {
        const showVideo = this.screen || this.videoOn;
        return html`
            <video
                class="${this.screen ? 'contain' : ''} ${this.self && !this.screen ? 'mirror' : ''} ${showVideo ? '' : 'hidden'}"
                autoplay
                playsinline
                ?muted=${this.self}
                .muted=${this.self}
            ></video>
            ${showVideo
                ? ''
                : html`<div class="avatar"><span style="background:hsl(${this._hue()} 45% 38%)">${(this.name || '?').trim().charAt(0).toUpperCase()}</span></div>`}
            ${this.connection && this.connection !== 'connected' && !this.self ? html`<div class="status">${this.connection === 'failed' ? 'Connection failed' : 'Connecting…'}</div>` : ''}
            <div class="label">
                ${this.screen ? html`<span style="display:flex">${icon('screen', 14)}</span>` : ''}
                ${!this.audioOn && !this.screen ? html`<span class="off">${icon('micOff', 14)}</span>` : ''}
                <span class="nm">${this.screen ? `${this.name} is presenting` : this.self ? `${this.name} (You)` : this.name}</span>
            </div>
        `;
    }
}
customElements.define('video-tile', VideoTile);
