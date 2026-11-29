if (require('electron-squirrel-startup')) process.exit(0);

const { app, BrowserWindow, Menu, ipcMain, desktopCapturer, session, shell, systemPreferences, screen, globalShortcut, clipboard } = require('electron');
const path = require('path');
const os = require('os');
const { createServer } = require('../server/signaling');
const { startTunnel } = require('./tunnel');
const fs = require('fs');

let mainWindow = null;
let pendingScreenSourceId = null;

// ---------- tiny JSON config store ----------
const configPath = () => path.join(app.getPath('userData'), 'config.json');
let bundled = {};
try {
    bundled = require('../huddle.config.json'); // set defaultServerUrl here to ship a hosted server with your installers
} catch {}
const DEFAULT_CONFIG = { serverUrl: bundled.defaultServerUrl || 'ws://localhost:8080', displayName: '', iceServers: [{ urls: 'stun:stun.l.google.com:19302' }], hideFromCapture: false, hideFromTaskbar: true };

function readConfig() {
    let saved = {};
    try {
        saved = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    } catch {}
    // A server address saved by an older version (the old localhost default) must not override the one shipped with this build.
    if (saved.serverUrl === 'ws://localhost:8080' && bundled.defaultServerUrl) delete saved.serverUrl;
    return { ...DEFAULT_CONFIG, ...saved, bundledServerUrl: bundled.defaultServerUrl || null };
}
function writeConfig(patch) {
    const next = { ...readConfig() };
    if (typeof patch?.serverUrl === 'string' && /^wss?:\/\//.test(patch.serverUrl)) next.serverUrl = patch.serverUrl;
    if (typeof patch?.displayName === 'string') next.displayName = patch.displayName.slice(0, 40);
    if (Array.isArray(patch?.iceServers)) next.iceServers = patch.iceServers;
    if (typeof patch?.hideFromCapture === 'boolean') next.hideFromCapture = patch.hideFromCapture;
    if (typeof patch?.hideFromTaskbar === 'boolean') next.hideFromTaskbar = patch.hideFromTaskbar;
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    fs.writeFileSync(configPath(), JSON.stringify(next, null, 2));
    return next;
}

// Excludes this window from screenshots and screen sharing by other apps (Meet, Teams, Zoom, OBS...).
// Windows 10 2004+: window is fully invisible to capture. macOS up to 14: hidden. macOS 15+ (ScreenCaptureKit) and Linux: not reliable.
function applyContentProtection(on) {
    if (process.platform === 'linux') return { on: false, warning: 'Hiding from screen capture is not supported on Linux.' };
    mainWindow?.setContentProtection(!!on);
    if (on && process.platform === 'darwin' && parseInt(os.release(), 10) >= 24) {
        return { on: true, warning: 'On macOS 15+, some capture tools can still see this window.' };
    }
    return { on: !!on };
}

function toggleWindowVisibility() {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
        mainWindow.hide();
        return false;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    // Windows can bring the taskbar button back after hide()/show(), so apply the setting again.
    mainWindow.setSkipTaskbar(!!readConfig().hideFromTaskbar);
    mainWindow.focus();
    return true;
}

let toggleHotkey = null;
function registerToggleHotkey(combo) {
    if (typeof combo !== 'string' || !combo) return false;
    if (toggleHotkey) globalShortcut.unregister(toggleHotkey);
    toggleHotkey = null;
    try {
        // If another app already owns this key, register() returns false and the in-window shortcut still works while focused.
        if (globalShortcut.register(combo, toggleWindowVisibility)) toggleHotkey = combo;
    } catch {} // not a valid accelerator
    return !!toggleHotkey;
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1280,
        height: 800,
        minWidth: 420,
        minHeight: 360,
        backgroundColor: '#0e1116',
        title: 'Huddle',
        skipTaskbar: readConfig().hideFromTaskbar, // no taskbar button (Windows/Linux)
        icon: path.join(__dirname, 'assets', 'logo.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    });
    mainWindow.setMenuBarVisibility(false);
    if (readConfig().hideFromTaskbar && process.platform === 'darwin') app.dock?.hide(); // macOS: no Dock icon
    applyContentProtection(readConfig().hideFromCapture);
    mainWindow.loadFile(path.join(__dirname, 'index.html'));
    // Open external links in the user's browser, never inside the app.
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//.test(url)) shell.openExternal(url);
        return { action: 'deny' };
    });
}

function setupMediaPermissions() {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((wc, permission, cb) => cb(['media', 'display-capture', 'fullscreen'].includes(permission)));

    // getDisplayMedia() in the renderer lands here. We hand back the source the user picked in our own picker.
    ses.setDisplayMediaRequestHandler(
        async (request, callback) => {
            try {
                const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
                const source = sources.find(s => s.id === pendingScreenSourceId) || sources[0];
                pendingScreenSourceId = null;
                if (!source) return callback({});
                // 'loopback' shares system audio on Windows; ignored elsewhere.
                callback(process.platform === 'win32' ? { video: source, audio: 'loopback' } : { video: source });
            } catch (e) {
                console.error('display media error', e);
                callback({});
            }
        },
        { useSystemPicker: false }
    );
}

function setupIpc() {
    // Built-in meeting server so the host never needs a terminal. Friends on the same network join via the LAN address.
    let local = null;
    ipcMain.handle('server:status', () => ({ running: !!local, port: local?.port || null }));
    ipcMain.handle('server:start-local', async () => {
        if (!local) {
            try {
                local = await createServer({ port: 8080 });
            } catch {
                local = await createServer({ port: 0 }); // 8080 busy: any free port
            }
        }
        const lan = Object.values(os.networkInterfaces())
            .flat()
            .find(i => i && i.family === 'IPv4' && !i.internal);
        return { port: local.port, lanUrl: lan ? `ws://${lan.address}:${local.port}` : null };
    });

    // Public internet address for the built-in server (so guests on other networks can join).
    let tunnel = null;
    let tunnelStarting = null;
    ipcMain.handle('tunnel:start', async () => {
        if (!local) throw new Error('The built-in server is not running');
        if (tunnel) return { url: tunnel.url };
        tunnelStarting ||= startTunnel({ port: local.port, dir: path.join(app.getPath('userData'), 'bin'), waitReachable: !process.env.HUDDLE_CLOUDFLARED })
            .then(t => (tunnel = t))
            .finally(() => (tunnelStarting = null));
        return { url: (await tunnelStarting).url };
    });
    app.on('before-quit', () => tunnel?.stop());

    ipcMain.handle('window:toggle-fullscreen', () => {
        if (!mainWindow) return false;
        mainWindow.setFullScreen(!mainWindow.isFullScreen());
        return mainWindow.isFullScreen();
    });

    ipcMain.handle('clipboard:write', (e, text) => {
        clipboard.writeText(String(text));
        return true;
    });

    // Nudge the window with Ctrl+Arrows. Stays inside the screen it is on.
    const STEP = 40;
    ipcMain.handle('window:move', (e, dir) => {
        if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isFullScreen() || mainWindow.isMaximized()) return false;
        const b = mainWindow.getBounds();
        const wa = screen.getDisplayMatching(b).workArea;
        const dx = dir === 'left' ? -STEP : dir === 'right' ? STEP : 0;
        const dy = dir === 'up' ? -STEP : dir === 'down' ? STEP : 0;
        if (!dx && !dy) return false;
        const x = Math.min(Math.max(b.x + dx, wa.x), wa.x + wa.width - b.width);
        const y = Math.min(Math.max(b.y + dy, wa.y), wa.y + wa.height - b.height);
        mainWindow.setBounds({ x: Math.round(x), y: Math.round(y), width: b.width, height: b.height });
        return true;
    });

    // Hide / show the window. Registered as a system-wide hotkey so it can bring the window back while it is hidden.
    ipcMain.handle('window:toggle-visibility', () => toggleWindowVisibility());
    ipcMain.handle('window:set-toggle-hotkey', (e, combo) => registerToggleHotkey(combo));
    app.on('will-quit', () => globalShortcut.unregisterAll());

    ipcMain.handle('window:set-protection', (e, on) => {
        const result = applyContentProtection(!!on);
        writeConfig({ hideFromCapture: result.on });
        return result;
    });

    ipcMain.handle('config:get', () => readConfig());
    ipcMain.handle('config:set', (e, patch) => writeConfig(patch));

    ipcMain.handle('screen:sources', async () => {
        if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') === 'denied') {
            return { error: 'Screen recording permission is denied. Enable it in System Settings → Privacy & Security.' };
        }
        const sources = await desktopCapturer.getSources({
            types: ['screen', 'window'],
            thumbnailSize: { width: 320, height: 200 },
            fetchWindowIcons: true,
        });
        return {
            sources: sources.map(s => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.toDataURL(), isScreen: s.id.startsWith('screen:') })),
        };
    });
    ipcMain.handle('screen:choose', (e, id) => {
        pendingScreenSourceId = typeof id === 'string' ? id : null;
        return true;
    });
}

app.whenReady().then(() => {
    // The default menu carries hidden accelerators (F11, Ctrl+R...) that would clash with the app's own shortcuts.
    if (app.isPackaged) Menu.setApplicationMenu(null);
    setupMediaPermissions();
    setupIpc();
    createWindow();
    app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());
