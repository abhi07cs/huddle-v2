const { test } = require('node:test');
const assert = require('node:assert');

test('invite parsing', async () => {
    const { parseInvite, inviteLink, isPrivateHost, shortInvite, inviteText } = await import('../src/app/rtc.js');
    assert.deepEqual(parseInvite('abc-defg-hij'), { room: 'abc-defg-hij', serverUrl: null });
    assert.deepEqual(parseInvite('  ABC-defg-hij '), { room: 'abc-defg-hij', serverUrl: null });
    assert.deepEqual(parseInvite('https://meet.example.com/r/abc-defg-hij'), { room: 'abc-defg-hij', serverUrl: 'wss://meet.example.com' });
    assert.deepEqual(parseInvite('http://192.168.1.20:8080/r/abc-defg-hij'), { room: 'abc-defg-hij', serverUrl: 'ws://192.168.1.20:8080' });
    assert.deepEqual(parseInvite('192.168.1.5:8080/erz-tfcs-meq'), { room: 'erz-tfcs-meq', serverUrl: 'ws://192.168.1.5:8080' });
    assert.deepEqual(parseInvite('meet.example.com/erz-tfcs-meq'), { room: 'erz-tfcs-meq', serverUrl: 'wss://meet.example.com' });
    assert.deepEqual(parseInvite('localhost:8080/erz-tfcs-meq'), { room: 'erz-tfcs-meq', serverUrl: 'ws://localhost:8080' });
    assert.deepEqual(parseInvite('happy-panda-demo-77.trycloudflare.com/abc-defg-hij'), { room: 'abc-defg-hij', serverUrl: 'wss://happy-panda-demo-77.trycloudflare.com' });
    // a bare code is enough, even when pasted with spaces, capitals, quotes or punctuation
    for (const t of ['abc-defg-hij', '  ABC-DEFG-HIJ ', 'abc defg hij', '"abc-defg-hij"', 'abc-defg-hij.']) assert.deepEqual(parseInvite(t), { room: 'abc-defg-hij', serverUrl: null }, t);
    assert.deepEqual(parseInvite('Join: https://meet.example.com/r/abc-defg-hij thanks'), { room: 'abc-defg-hij', serverUrl: 'wss://meet.example.com' });
    assert.equal(parseInvite('!!'), null);
    assert.equal(parseInvite('hello world'), null);
    assert.equal(inviteLink('wss://meet.example.com', 'abc-defg-hij'), 'https://meet.example.com/r/abc-defg-hij');
    assert.equal(inviteLink('ws://10.0.0.5:8080', 'abc-defg-hij'), 'http://10.0.0.5:8080/r/abc-defg-hij');
    assert.equal(shortInvite('ws://192.168.1.5:8080', 'abc-defg-hij'), '192.168.1.5:8080/abc-defg-hij');
    assert.equal(inviteText('wss://huddle.onrender.com', 'abc-defg-hij', 'wss://huddle.onrender.com'), 'abc-defg-hij');
    assert.equal(inviteText('wss://other.example.com', 'abc-defg-hij', 'wss://huddle.onrender.com'), 'other.example.com/abc-defg-hij');
    assert.equal(inviteText('ws://192.168.1.5:8080', 'abc-defg-hij', null), '192.168.1.5:8080/abc-defg-hij');
    assert.ok(isPrivateHost('ws://192.168.1.5:8080') && isPrivateHost('ws://localhost:8080'));
    assert.ok(!isPrivateHost('wss://meet.example.com'));
});
