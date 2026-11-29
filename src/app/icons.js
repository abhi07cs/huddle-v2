import { html } from '../assets/lit-core-2.7.4.min.js';

// 24x24 stroke icons (original, simple geometry).
const P = {
    mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
    micOff: 'M3 3l18 18M9 9v3a3 3 0 0 0 5 2.2M15 9.3V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.6 2.8M12 18v3',
    video: 'M3 7h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H3zM16 11l5-3v8l-5-3',
    videoOff: 'M3 3l18 18M7 7H3v10h11a2 2 0 0 0 1.5-.7M16 12V9a2 2 0 0 0-2-2h-1.5M16 11l5-3v8',
    screen: 'M3 5h18v11H3zM8 20h8M12 16v4M12 13V8M9.5 10.5L12 8l2.5 2.5',
    screenStop: 'M3 5h18v11H3zM8 20h8M12 16v4M9.5 8.5l5 5M14.5 8.5l-5 5',
    chat: 'M4 5h16v11H9l-5 4z',
    users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14a6.5 6.5 0 0 1 3.5 6',
    phoneOff: 'M3 3l18 18M7.5 9.5C6.6 11 8 13.5 10 15M20 15.5l-3-1.5-2 1.5M4 8.5l1-3 3 1',
    settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 13.5l1.6 1.2-1.8 3.1-1.9-.6a7 7 0 0 1-1.5.9L15.4 20h-3.6l-.4-1.9a7 7 0 0 1-1.5-.9l-1.9.6L6 14.7l1.6-1.2a7 7 0 0 1 0-1.8L6 10.5 7.9 7.4l1.9.6a7 7 0 0 1 1.5-.9L11.8 5h3.6l.4 2.1c.5.2 1 .5 1.5.9l1.9-.6 1.8 3.1-1.6 1.2c.1.6.1 1.2 0 1.8z',
    copy: 'M9 9h11v11H9zM5 15V4h11',
    x: 'M6 6l12 12M18 6L6 18',
    send: 'M4 12l16-8-6 16-3-7z',
    check: 'M5 12.5l4.5 4.5L19 7.5',
    eyeOff: 'M3 3l18 18M10.6 5.1A9.5 9.5 0 0 1 12 5c5 0 8.5 4.5 9.5 7a13 13 0 0 1-2.6 3.7M6.6 6.7A13 13 0 0 0 2.5 12C3.5 14.5 7 19 12 19c1.5 0 2.8-.4 4-1M9.9 9.9a3 3 0 0 0 4.2 4.2',
    eye: 'M2.5 12C3.5 9.5 7 5 12 5s8.5 4.5 9.5 7c-1 2.5-4.5 7-9.5 7s-8.5-4.5-9.5-7zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M18 10h.01M7 14h10',
    pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
};

export const icon = (name, size = 22) => html`<svg
    width=${size}
    height=${size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
>
    <path d=${P[name]} />
</svg>`;
