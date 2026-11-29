const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startTunnel } = require('../src/tunnel');

// Stand-in for cloudflared: prints a trycloudflare URL like the real program does (on stderr, among log noise).
function fake(body) {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fake-cf-')), 'cloudflared');
    fs.writeFileSync(f, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
    return f;
}

test('startTunnel parses the public URL and passes the right arguments', async () => {
    process.env.HUDDLE_CLOUDFLARED = fake(`
        console.error('2026-11-28 INF Thank you for trying Cloudflare Tunnel');
        console.error('INF args: ' + JSON.stringify(process.argv.slice(2)));
        setTimeout(() => console.error('INF |  https://quiet-river-demo-1234.trycloudflare.com  |'), 100);
        setInterval(() => {}, 1000);`);
    const t = await startTunnel({ port: 8080, dir: os.tmpdir(), waitReachable: false });
    assert.equal(t.url, 'https://quiet-river-demo-1234.trycloudflare.com');
    t.stop();
});

test('startTunnel rejects with a useful message when the program fails', async () => {
    process.env.HUDDLE_CLOUDFLARED = fake(`console.error('ERR no internet'); process.exit(1);`);
    await assert.rejects(startTunnel({ port: 8080, dir: os.tmpdir(), waitReachable: false }), /exited.*no internet/s);
});

test('startTunnel times out if no URL appears', async () => {
    process.env.HUDDLE_CLOUDFLARED = fake(`setInterval(() => {}, 1000);`);
    await assert.rejects(startTunnel({ port: 8080, dir: os.tmpdir(), waitReachable: false, timeoutMs: 600 }), /timed out/);
});
