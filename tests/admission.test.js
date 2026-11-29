const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { WebSocket } = require('ws');
const { createServer } = require('../server/signaling');

let server;
before(async () => (server = await createServer({ port: 0, host: '127.0.0.1' })));
after(() => server.close());

// A tiny client that records every message and lets tests wait for one.
function client(room, name, create = false) {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
    const log = [];
    const waiters = [];
    ws.on('message', d => {
        const m = JSON.parse(d);
        log.push(m);
        waiters.filter(w => w.type === m.type).forEach(w => w.res(m));
    });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', room, name, create })));
    return {
        ws,
        log,
        send: m => ws.send(JSON.stringify(m)),
        next: (type, ms = 2000) =>
            new Promise((res, rej) => {
                const found = log.find(m => m.type === type && !m._seen);
                if (found) return (found._seen = true), res(found);
                const t = setTimeout(() => rej(new Error(`timeout waiting for ${type}; got ${log.map(m => m.type)}`)), ms);
                waiters.push({ type, res: m => (clearTimeout(t), (m._seen = true), res(m)) });
            }),
    };
}

test('first person is host; later joiners wait and the host can admit', async () => {
    const host = client('knock-1', 'Host', true);
    const j = await host.next('joined');
    assert.equal(j.hostId, j.id);
    assert.equal(j.open, false);

    const guest = client('knock-1', 'Guest');
    await guest.next('waiting');
    const reqs = await host.next('requests');
    // 'requests' may first be an empty announce; wait for the one listing the guest.
    let list = reqs.list;
    if (!list.length) list = (await host.next('requests')).list;
    assert.equal(list[0].name, 'Guest');
    assert.ok(!guest.log.some(m => m.type === 'joined'), 'guest not admitted yet');

    host.send({ type: 'admit', id: list[0].id });
    const gj = await guest.next('joined');
    assert.equal(gj.peers.length, 1);
    assert.equal(gj.hostId, j.id);
    await host.next('peer-joined');
});

const lastRequests = c => [...c.log].reverse().find(m => m.type === 'requests')?.list || [];
const until = async (fn, ms = 2000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
        const v = fn();
        if (v) return v;
        await new Promise(r => setTimeout(r, 25));
    }
    throw new Error('condition not met in time');
};

test('host can deny; waiting guests cannot admit anyone', async () => {
    const host = client('knock-2', 'Host', true);
    await host.next('joined');
    const g1 = client('knock-2', 'G1');
    await g1.next('waiting');
    const r1 = await until(() => lastRequests(host).find(r => r.name === 'G1'));
    host.send({ type: 'deny', id: r1.id });
    await g1.next('denied');
    await until(() => lastRequests(host).length === 0);

    const g2 = client('knock-2', 'G2');
    const g3 = client('knock-2', 'G3');
    await g2.next('waiting');
    await g3.next('waiting');
    await until(() => lastRequests(host).length === 2);
    g2.send({ type: 'admit', id: lastRequests(host).find(r => r.name === 'G3').id });
    await new Promise(r => setTimeout(r, 300));
    assert.ok(!g3.log.some(m => m.type === 'joined'), 'a waiting guest cannot admit someone');
});

test('turning off "ask to join" admits everyone waiting and new joiners enter directly', async () => {
    const host = client('knock-3', 'Host', true);
    await host.next('joined');
    const g1 = client('knock-3', 'G1');
    await g1.next('waiting');
    host.send({ type: 'set-open', open: true });
    await g1.next('joined');
    const g2 = client('knock-3', 'G2');
    await g2.next('joined'); // no waiting
    assert.ok(!g2.log.some(m => m.type === 'waiting'));
});

test('host leaving hands host to the next member', async () => {
    const host = client('knock-4', 'Host', true);
    const hj = await host.next('joined');
    host.send({ type: 'set-open', open: true });
    const g = client('knock-4', 'G');
    const gj = await g.next('joined');
    host.ws.close();
    let room = await g.next('room');
    while (room.hostId !== gj.id) room = await g.next('room');
    assert.equal(room.hostId, gj.id);
});

test('joining a meeting that does not exist is refused (no accidental solo rooms)', async () => {
    const lone = client('nobody-here', 'Lost');
    const err = await lone.next('error');
    assert.equal(err.code, 'not-found');
    assert.ok(!lone.log.some(m => m.type === 'joined'));
});

test('app-level ping gets a pong (keeps proxies from closing an idle connection)', async () => {
    const c = client('ping-1', 'P', true);
    await c.next('joined');
    c.send({ type: 'ping' });
    await c.next('pong');
});

test('a dropped guest can rejoin with its token without the host admitting again', async () => {
    const host = client('rejoin-1', 'Host', true);
    const hj = await host.next('joined');
    const guest = client('rejoin-1', 'Guest');
    await guest.next('waiting');
    let reqs = await host.next('requests');
    while (!reqs.list.length) reqs = await host.next('requests');
    host.send({ type: 'admit', id: reqs.list[0].id });
    const gj = await guest.next('joined');
    assert.ok(gj.token);

    guest.ws.terminate(); // connection drops
    await host.next('peer-left');

    // rejoin: same room, room stays "ask to join", but the token skips the knock
    const back = new WebSocket(`ws://127.0.0.1:${server.port}`);
    const msgs = [];
    back.on('message', d => msgs.push(JSON.parse(d)));
    await new Promise(r => back.on('open', r));
    back.send(JSON.stringify({ type: 'join', room: 'rejoin-1', name: 'Guest', create: true, token: gj.token }));
    await new Promise(r => setTimeout(r, 300));
    assert.ok(msgs.some(m => m.type === 'joined'), 'rejoined without waiting');
    assert.ok(!msgs.some(m => m.type === 'waiting'));
    assert.equal(msgs.find(m => m.type === 'joined').hostId, hj.id);

    // a stranger with a made-up token still has to knock
    const stranger = client('rejoin-1', 'Eve');
    await stranger.next('waiting');
    back.close();
});
