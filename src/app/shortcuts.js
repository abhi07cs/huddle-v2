// In-app keyboard shortcuts: defaults, matching, and per-user customization (stored in localStorage).

export const ACTIONS = [
    { id: 'mic', label: 'Toggle Microphone', desc: 'Mute or unmute yourself', def: 'Ctrl+D' },
    { id: 'camera', label: 'Toggle Camera', desc: 'Turn your camera on or off', def: 'Ctrl+E' },
    { id: 'share', label: 'Toggle Screen Share', desc: 'Start or stop presenting your screen', def: 'Ctrl+Shift+S' },
    { id: 'chat', label: 'Toggle Chat', desc: 'Show or hide the in-call chat', def: 'Ctrl+Shift+C' },
    { id: 'people', label: 'Toggle People', desc: 'Show or hide the participant list', def: 'Ctrl+Shift+P' },
    { id: 'invite', label: 'Copy Meeting Link', desc: 'Copy the meeting link to the clipboard', def: 'Ctrl+Shift+L' },
    { id: 'lowpower', label: 'Toggle Low Power Mode', desc: 'Smaller picture, cooler laptop', def: 'Ctrl+Shift+B' },
    { id: 'fullscreen', label: 'Toggle Full Screen', desc: 'Enter or leave full screen', def: 'F11' },
    { id: 'shortcuts', label: 'Show Keyboard Shortcuts', desc: 'Open this list', def: 'Ctrl+/' },
    { id: 'winUp', label: 'Move Window Up', desc: 'Nudge the Huddle window up', def: 'Ctrl+Up' },
    { id: 'winDown', label: 'Move Window Down', desc: 'Nudge the Huddle window down', def: 'Ctrl+Down' },
    { id: 'winLeft', label: 'Move Window Left', desc: 'Nudge the Huddle window left', def: 'Ctrl+Left' },
    { id: 'winRight', label: 'Move Window Right', desc: 'Nudge the Huddle window right', def: 'Ctrl+Right' },
    { id: 'winToggle', label: 'Toggle Window Visibility', desc: 'Hide or show Huddle (works even when another app is focused)', def: 'Ctrl+\\' },
];

const bridge = () => window.huddle;

/** Window-level actions are handled by the Electron main process. Returns true if the action was one of them. */
export function runWindowAction(id) {
    const dir = { winUp: 'up', winDown: 'down', winLeft: 'left', winRight: 'right' }[id];
    if (dir) {
        bridge()?.moveWindow?.(dir);
        return true;
    }
    if (id === 'winToggle') {
        bridge()?.toggleWindowVisibility?.();
        return true;
    }
    return false;
}

/** The hide/show key must work while Huddle is hidden or unfocused, so main registers it as a system-wide hotkey. */
export function syncWindowHotkey(map) {
    try {
        bridge()?.setToggleHotkey?.(map.winToggle);
    } catch {}
}

const KEY = 'huddle.shortcuts';

export const defaults = () => Object.fromEntries(ACTIONS.map(a => [a.id, a.def]));

export function loadShortcuts() {
    const map = defaults();
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
        for (const a of ACTIONS) if (typeof saved[a.id] === 'string') map[a.id] = saved[a.id];
    } catch {}
    return map;
}

export function saveShortcuts(map) {
    try {
        localStorage.setItem(KEY, JSON.stringify(map));
    } catch {}
    syncWindowHotkey(map);
}

const NAMES = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space', Escape: 'Esc' };

/** "Ctrl+Shift+S" style string for a keyboard event (Cmd on macOS counts as Ctrl). Null for bare modifier presses. */
export function comboFromEvent(e) {
    const k = e.key;
    if (!k || ['Control', 'Shift', 'Alt', 'Meta'].includes(k)) return null;
    const key = NAMES[k] || (k.length === 1 ? k.toUpperCase() : k);
    const parts = [];
    if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    parts.push(key);
    return parts.join('+');
}

/** A shortcut must not hijack normal typing: require a modifier, or a function key. */
export const isAcceptable = combo => /^(Ctrl|Alt)\+/.test(combo) || /^F([1-9]|1[0-2])$/.test(combo) || /^Shift\+F([1-9]|1[0-2])$/.test(combo);
