// End-to-end: spins up the real signaling server and two real Chromium peers with fake camera/mic.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { createServer } = require('../server/signaling');
const { chromium } = require('playwright');

let server, browser;
const ARGS = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'];

before(async () => {
    server = await createServer({ port: 0, host: '127.0.0.1' });
    browser = await chromium.launch({ args: ARGS });
});
after(async () => {
    await browser?.close();
    await server?.close();
});

async function newPeer(name, room) {
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 1200, height: 760 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => console.error(`[${name}] pageerror`, e.message));
    // Headless has no screen picker; substitute an animated canvas for getDisplayMedia.
    await page.addInitScript(() => {
        navigator.mediaDevices.getDisplayMedia = async () => {
            const c = document.createElement('canvas');
            c.width = 1280;
            c.height = 720;
            const g = c.getContext('2d');
            setInterval(() => {
                g.fillStyle = '#123';
                g.fillRect(0, 0, 1280, 720);
                g.fillStyle = '#fff';
                g.font = '80px sans-serif';
                g.fillText('SHARED ' + Date.now() % 10000, 100, 360);
            }, 50);
            return c.captureStream(20);
        };
    });
    await page.goto(`http://127.0.0.1:${server.port}/r/${room}`);
    await page.fill('input[placeholder="Jane Doe"]', name);
    return page;
}

// The host starts a meeting with "New meeting" (the only way to create a room); returns the page and room code.
async function startMeeting(name) {
    const page = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 1200, height: 760 } }).then(c => c.newPage());
    page.on('pageerror', e => console.error(`[${name}] pageerror`, e.message));
    await page.goto(`http://127.0.0.1:${server.port}/`);
    await page.fill('input[placeholder="Jane Doe"]', name);
    await page.getByRole('button', { name: 'New meeting' }).click();
    await page.waitForSelector('huddle-app >> meeting-view');
    const room = await page.evaluate(() => document.querySelector('huddle-app').shadowRoot.querySelector('meeting-view').room);
    return { page, room };
}

// Pierce shadow DOM helper: evaluate inside <meeting-view> shadow root.
const meeting = (page, fn, arg) =>
    page.evaluate(([src, a]) => new Function('root', 'arg', `return (${src})(root, arg)`)(document.querySelector('huddle-app').shadowRoot.querySelector('meeting-view').shadowRoot, a), [fn.toString(), arg]);

test('two peers connect, see each other, chat, and share a screen', async () => {
    const { page: alice, room } = await startMeeting('Alice');

    const bob = await newPeer('Bob', room);
    await bob.getByRole('button', { name: 'Join', exact: true }).click();
    // Bob must wait for the host to let him in.
    await bob.waitForSelector('text=Asking to join');
    assert.equal(await bob.locator('huddle-app >> meeting-view').count(), 0, 'guest is not in the meeting before approval');
    await alice.locator('button:has-text("Admit")').first().click();
    await bob.waitForSelector('huddle-app >> meeting-view');

    // Each side should end up with a remote video tile that is actually decoding frames.
    const remoteFrames = page =>
        meeting(page, root => {
            const tiles = [...root.querySelectorAll('video-tile')].filter(t => !t.self);
            return tiles.map(t => ({ name: t.name, w: t.renderRoot.querySelector('video').videoWidth, conn: t.connection }));
        });
    await alice.waitForFunction(() => true);
    for (const [page, other] of [[alice, 'Bob'], [bob, 'Alice']]) {
        let res;
        for (let i = 0; i < 40; i++) {
            res = await remoteFrames(page);
            if (res.length === 1 && res[0].w > 0) break;
            await page.waitForTimeout(250);
        }
        assert.equal(res.length, 1, 'one remote tile');
        assert.equal(res[0].name, other);
        assert.ok(res[0].w > 0, `${other}'s video should be decoding (videoWidth>0), got ${JSON.stringify(res)}`);
        assert.equal(res[0].conn, 'connected');
    }

    // Chat
    await alice.click('button[title="Chat"]');
    await bob.click('button[title="Chat"]');
    await alice.fill('input[name=text]', 'hello bob');
    await alice.press('input[name=text]', 'Enter');
    await bob.waitForFunction(() => document.querySelector('huddle-app').shadowRoot.querySelector('meeting-view').shadowRoot.textContent.includes('hello bob'));

    // Mute state propagates
    await alice.click('button[title^="Microphone"]');
    await bob.waitForFunction(() => {
        const mv = document.querySelector('huddle-app').shadowRoot.querySelector('meeting-view');
        return [...mv.shadowRoot.querySelectorAll('video-tile')].some(t => t.name === 'Alice' && t.audioOn === false);
    });

    // Screen share: Alice presents, Bob should get a screen tile that decodes frames.
    await alice.click('button[title="Present screen"]');
    let screen;
    for (let i = 0; i < 60; i++) {
        screen = await meeting(bob, root => {
            const t = [...root.querySelectorAll('video-tile')].find(t => t.screen);
            return t && { name: t.name, w: t.renderRoot.querySelector('video').videoWidth };
        });
        if (screen?.w > 0) break;
        await bob.waitForTimeout(250);
    }
    assert.ok(screen && screen.w >= 640, `screen share should arrive at Bob, got ${JSON.stringify(screen)}`);
    assert.equal(screen.name, 'Alice');
    await bob.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/bob-sees-share.png` : undefined });

    // Stop sharing → tile disappears; camera tile remains.
    await alice.click('button[title="Stop presenting"]');
    await bob.waitForFunction(() => !document.querySelector('huddle-app').shadowRoot.querySelector('meeting-view').shadowRoot.querySelector('video-tile[screen]'), null, { timeout: 8000 });

    // Leaving removes the tile
    await alice.click('button[title="Leave call"]');
    await bob.waitForFunction(() => document.querySelector('huddle-app').shadowRoot.querySelector('meeting-view').shadowRoot.querySelectorAll('video-tile').length === 1);
});

test('room capacity and invalid codes are rejected', async () => {
    const { WebSocket } = require('ws');
    const url = `ws://127.0.0.1:${server.port}`;
    const join = room =>
        new Promise(res => {
            const ws = new WebSocket(url);
            ws.on('open', () => ws.send(JSON.stringify({ type: 'join', room, name: 'x', create: true })));
            ws.on('message', d => res({ ws, msg: JSON.parse(d) }));
        });
    assert.equal((await join('!!')).msg.code, 'bad-room');
    const socks = [];
    const first = await join('full-room'); // becomes host
    first.ws.send(JSON.stringify({ type: 'set-open', open: true })); // let everyone straight in
    socks.push(first.ws);
    await new Promise(r => setTimeout(r, 100));
    for (let i = 1; i < 8; i++) socks.push((await join('full-room')).ws);
    assert.equal((await join('full-room')).msg.code, 'room-full');
    socks.forEach(s => s.close());
});

async function newPeerAdmitted(host, name, room) {
    const p = await newPeer(name, room);
    await p.getByRole('button', { name: 'Join', exact: true }).click();
    await host.locator('button:has-text("Admit")').first().click();
    await p.waitForSelector('huddle-app >> meeting-view');
    return p;
}

test('three peers, and a late joiner receives an in-progress screen share', async () => {
    const { page: alice, room } = await startMeeting('Alice');
    const bob = await newPeerAdmitted(alice, 'Bob', room);
    await alice.click('button[title="Present screen"]');
    const carol = await newPeerAdmitted(alice, 'Carol', room); // joins mid-share

    for (const page of [alice, bob, carol]) {
        await page.waitForFunction(
            ([n, scr]) => {
                const root = document.querySelector('huddle-app').shadowRoot.querySelector('meeting-view').shadowRoot;
                const tiles = [...root.querySelectorAll('video-tile')].filter(t => !t.self);
                const cams = tiles.filter(t => !t.screen);
                const ok = cams.length === 2 && cams.every(t => t.renderRoot.querySelector('video').videoWidth > 0);
                const screens = tiles.filter(t => t.screen && t.renderRoot.querySelector('video').videoWidth > 0);
                return ok && screens.length === scr;
            },
            [2, page === alice ? 0 : 1],
            { timeout: 20000 }
        );
    }
});

test('keyboard shortcuts work, can be rebound and reset; narrow windows keep every control', async () => {
    const { page } = await startMeeting('Kay');
    const mv = fn => page.evaluate(fn);
    const micOff = () => page.evaluate(() => document.querySelector('huddle-app').shadowRoot.querySelector('meeting-view').client.audioOn === false);
    const panel = () => page.evaluate(() => document.querySelector('huddle-app').shadowRoot.querySelector('meeting-view').panel);

    await page.keyboard.press('Control+D');
    assert.equal(await micOff(), true, 'Ctrl+D mutes');
    await page.keyboard.press('Control+D');
    assert.equal(await micOff(), false, 'Ctrl+D unmutes');
    await page.keyboard.press('Control+Shift+C');
    assert.equal(await panel(), 'chat');
    await page.keyboard.press('Control+Shift+P');
    assert.equal(await panel(), 'people');

    // Open the dialog, rebind "Toggle Microphone" to Alt+M, use it, then reset.
    await page.keyboard.press('Control+/');
    await page.waitForSelector('text=Keyboard Shortcuts');
    await page.locator('.srow', { hasText: 'Toggle Microphone' }).locator('button.key').click();
    await page.keyboard.press('Alt+M');
    assert.equal(await page.locator('.srow', { hasText: 'Toggle Microphone' }).locator('button.key').innerText(), 'Alt+M');
    // A clash is refused: Ctrl+E is "Toggle Camera"
    await page.locator('.srow', { hasText: 'Toggle Microphone' }).locator('button.key').click();
    await page.keyboard.press('Control+E');
    assert.equal(await page.locator('.srow', { hasText: 'Toggle Microphone' }).locator('button.key').innerText(), 'Press keys…'.replace('Press keys…', 'Press keys…'));
    await page.keyboard.press('Escape'); // cancel recording
    await page.keyboard.press('Escape'); // close dialog
    await page.keyboard.press('Alt+M');
    assert.equal(await micOff(), true, 'rebound shortcut works');
    await page.keyboard.press('Alt+M');
    await page.keyboard.press('Control+/');
    await page.getByRole('button', { name: 'Reset to Defaults' }).click();
    assert.equal(await page.locator('.srow', { hasText: 'Toggle Microphone' }).locator('button.key').innerText(), 'Ctrl+D');
    await page.keyboard.press('Escape');

    // Responsive: at phone width all control buttons are still on screen (chat, people, share, leave...).
    for (const [w, h] of [[420, 640], [760, 480], [1100, 700]]) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(200);
        const res = await page.evaluate(() => {
            const root = document.querySelector('huddle-app').shadowRoot.querySelector('meeting-view').shadowRoot;
            const btns = [...root.querySelectorAll('.cbtn')];
            const clickable = b => {
                const r = b.getBoundingClientRect();
                if (!(r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1)) return false;
                const hit = root.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); // not covered by a panel or dialog
                return hit === b || b.contains(hit);
            };
            return { total: btns.length, visible: btns.filter(clickable).length, hscroll: document.documentElement.scrollWidth > innerWidth };
        });
        assert.equal(res.visible, res.total, `all controls visible at ${w}x${h}: ${JSON.stringify(res)}`);
        assert.equal(res.hscroll, false, `no horizontal scroll at ${w}x${h}`);
        if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/resp-${w}x${h}.png` });
    }
});
