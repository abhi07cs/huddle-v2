const { test } = require('node:test');
const assert = require('node:assert');

test('shortcut combos are normalized and validated', async () => {
    const { comboFromEvent, isAcceptable, ACTIONS, defaults } = await import('../src/app/shortcuts.js');
    assert.equal(comboFromEvent({ key: 'd', ctrlKey: true }), 'Ctrl+D');
    assert.equal(comboFromEvent({ key: 'S', ctrlKey: true, shiftKey: true }), 'Ctrl+Shift+S');
    assert.equal(comboFromEvent({ key: 'm', metaKey: true }), 'Ctrl+M'); // Cmd counts as Ctrl on macOS
    assert.equal(comboFromEvent({ key: 'ArrowUp', ctrlKey: true }), 'Ctrl+Up');
    assert.equal(comboFromEvent({ key: 'F11' }), 'F11');
    assert.equal(comboFromEvent({ key: 'Control', ctrlKey: true }), null);
    assert.ok(isAcceptable('Ctrl+D') && isAcceptable('F11') && isAcceptable('Alt+Left'));
    assert.ok(!isAcceptable('A') && !isAcceptable('Shift+A'), 'plain typing keys cannot be shortcuts');
    const combos = Object.values(defaults());
    assert.equal(new Set(combos).size, combos.length, 'default shortcuts do not clash');
    assert.ok(ACTIONS.every(a => isAcceptable(a.def)));
    const d = defaults();
    assert.deepEqual([d.winUp, d.winDown, d.winLeft, d.winRight, d.winToggle], ['Ctrl+Up', 'Ctrl+Down', 'Ctrl+Left', 'Ctrl+Right', 'Ctrl+\\']);
    assert.equal(comboFromEvent({ key: '\\', ctrlKey: true }), d.winToggle, 'Ctrl+\\ from a real key event matches the default');
});
