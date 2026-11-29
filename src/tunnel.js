// Opens a free public HTTPS address for the host's built-in server using a Cloudflare "quick tunnel"
// (no account needed). Guests anywhere on the internet can then use the invite, with no router setup.
// Only signaling goes through the tunnel; audio/video still flow directly between participants.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

function assetName() {
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    if (process.platform === 'win32') return `cloudflared-windows-${arch === 'arm64' ? 'arm64' : 'amd64'}.exe`;
    if (process.platform === 'darwin') return `cloudflared-darwin-${arch}.tgz`;
    return `cloudflared-linux-${arch}`;
}

function download(url, dest, redirects = 6) {
    return new Promise((resolve, reject) => {
        https
            .get(url, { headers: { 'User-Agent': 'huddle' } }, res => {
                if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
                    res.resume();
                    return resolve(download(new URL(res.headers.location, url).toString(), dest, redirects - 1));
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(new Error(`download failed (HTTP ${res.statusCode})`));
                }
                const tmp = `${dest}.part`;
                const out = fs.createWriteStream(tmp);
                res.pipe(out);
                out.on('finish', () => out.close(() => (fs.renameSync(tmp, dest), resolve())));
                out.on('error', reject);
                res.on('error', reject);
            })
            .on('error', reject);
    });
}

/** Returns a path to a cloudflared executable, downloading it once into `dir` if needed. */
async function ensureBinary(dir) {
    if (process.env.HUDDLE_CLOUDFLARED) return process.env.HUDDLE_CLOUDFLARED; // override / offline installs
    fs.mkdirSync(dir, { recursive: true });
    const exe = path.join(dir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
    if (fs.existsSync(exe)) return exe;
    const asset = assetName();
    const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`;
    if (asset.endsWith('.tgz')) {
        const tgz = path.join(dir, asset);
        await download(url, tgz);
        await new Promise((res, rej) => execFile('tar', ['-xzf', tgz, '-C', dir], e => (e ? rej(e) : res())));
        fs.rmSync(tgz, { force: true });
    } else {
        await download(url, exe);
    }
    if (process.platform !== 'win32') fs.chmodSync(exe, 0o755);
    return exe;
}

function probe(url, ms) {
    return new Promise(resolve => {
        const deadline = Date.now() + ms;
        const tryOnce = () => {
            const req = https.get(`${url}/healthz`, { timeout: 4000 }, res => {
                res.resume();
                if (res.statusCode === 200) return resolve(true);
                retry();
            });
            req.on('error', retry);
            req.on('timeout', () => req.destroy());
        };
        const retry = () => (Date.now() < deadline ? setTimeout(tryOnce, 1000) : resolve(false));
        tryOnce();
    });
}

/** Starts the tunnel to http://127.0.0.1:<port>. Resolves { url, stop }. */
async function startTunnel({ port, dir, timeoutMs = 60000, waitReachable = true }) {
    const binary = await ensureBinary(dir);
    return new Promise((resolve, reject) => {
        const child = spawn(binary, ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], { windowsHide: true });
        let done = false;
        let tail = '';
        const stop = () => {
            try {
                child.kill();
            } catch {}
        };
        const timer = setTimeout(() => fail(new Error('timed out waiting for the tunnel (is the internet reachable?)')), timeoutMs);
        const fail = err => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            stop();
            reject(err);
        };
        const onData = async buf => {
            tail = (tail + buf.toString()).slice(-4000);
            const m = tail.match(URL_RE);
            if (m && !done) {
                done = true;
                clearTimeout(timer);
                if (waitReachable) await probe(m[0], 30000); // DNS/edge needs a few seconds before the address works
                resolve({ url: m[0], stop });
            }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('error', e => fail(new Error(`couldn't start the tunnel program: ${e.message}`)));
        child.on('exit', code => fail(new Error(`tunnel program exited (code ${code}). ${tail.split('\n').slice(-3).join(' ').trim()}`)));
    });
}

module.exports = { startTunnel, ensureBinary, assetName };
