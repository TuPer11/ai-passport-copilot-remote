'use strict';

const assert = require('node:assert/strict');
const net = require('node:net');
const dgram = require('node:dgram');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { createBridge, utf8Chunks } = require('./passport-bridge.cjs');

test('retains complete UTF-8 characters', () => {
    const text = 'A测试😀\n'.repeat(120);
    const chunks = utf8Chunks(text, 280);
    assert.equal(chunks.join(''), text);
    assert.ok(chunks.every(part => Buffer.byteLength(part) <= 280));
});

test('device discovery, approval, file review, reply and voice', { timeout: 10000 }, async t => {
    let state = { panel: 'copilot', turn: 'one', state: 'idle', reply: '' };
    const calls = [];
    const workbench = {
        async evaluate(action, data) {
            if (action === 'snapshot') return state;
            calls.push({ action, data });
            if (action === 'approve') state = { ...state, approval: null };
            if (action === 'edit') state = { ...state, edits: null };
            return true;
        },
        close() {},
    };
    const bridge = await createBridge({ device: '127.0.0.1', udp: 0, tcp: 0 }, workbench,
        async chunks => { assert.equal(chunks[0].length, 2048); return '继续'; }, () => {});
    t.after(bridge.close);

    const broadcast = dgram.createSocket('udp4');
    t.after(() => broadcast.close());
    broadcast.send('AIP-COPBridge-DISCOVER-V1', bridge.udp, '127.0.0.1');
    const [discovery] = await once(broadcast, 'message');
    assert.deepEqual(JSON.parse(discovery), { t: 'bridge', port: bridge.tcp });

    const messages = [];
    async function connectDevice() {
        const socket = net.createConnection(bridge.tcp, '127.0.0.1');
        await once(socket, 'connect');
        t.after(() => socket.destroy());
        const lines = createInterface({ input: socket });
        lines.on('line', line => messages.push(JSON.parse(line)));
        socket.write('{"t":"hello","proto":1}\n');
        return socket;
    }
    async function until(check) {
        for (let attempt = 0; attempt < 80; attempt++) {
            const result = check();
            if (result) return result;
            await delay(20);
        }
        assert.fail('Expected bridge message or workbench action did not arrive');
    }
    const send = (socket, message) => socket.write(`${JSON.stringify(message)}\n`);
    const find = (type, field, value, start = 0) => messages.slice(start).find(message =>
        message.t === type && (field === undefined || message[field] === value));

    let device = await connectDevice();
    await until(() => find('state', 's', 'idle'));
    // A fully allowed turn should only send state and reply, even while a tool runs.
    state = { ...state, state: 'busy' };
    await until(() => find('state', 's', 'busy'));
    state = { ...state, state: 'done', reply: '工具已执行。' };
    await until(() => find('text', 'd', '工具已执行。'));
    assert.equal(find('approval'), undefined);

    // A PC-side Allow removes the pending UI card. Its old device ID must be rejected.
    state = { ...state, turn: 'two', state: 'busy', reply: '',
        approval: { key: 'pc-allow', text: 'Run command 1?', actionable: true } };
    const first = await until(() => find('approval', 'text', 'Run command 1?'));
    const clickedOnPc = Date.now();
    state = { ...state, approval: null };
    await until(() => find('approval_done', 'id', first.id));
    assert.ok(Date.now() - clickedOnPc < 750, 'PC decision should be reflected within 750 ms');
    state = { ...state, approval: { key: 'remote-deny', text: 'Run command 2?', actionable: true } };
    const second = await until(() => find('approval', 'text', 'Run command 2?'));
    assert.notEqual(first.id, second.id);
    send(device, { t: 'approval', id: first.id, allow: true });
    send(device, { t: 'approval', id: second.id, allow: false });
    send(device, { t: 'approval', id: second.id, allow: true });
    await until(() => find('approval_done', 'id', second.id));
    assert.deepEqual(calls.map(call => [call.action, call.data.key, call.data.allow]),
        [['approve', 'remote-deny', false]]);

    // A reconnect while waiting replays the current approval with a new ID.
    state = { ...state, approval: { key: 'reconnect', text: 'Run command 3?', actionable: true } };
    const third = await until(() => find('approval', 'text', 'Run command 3?'));
    device.destroy();
    await once(device, 'close');
    await delay(100);
    const start = messages.length;
    device = await connectDevice();
    const replay = await until(() => find('approval', 'text', 'Run command 3?', start));
    assert.notEqual(replay.id, third.id);
    send(device, { t: 'approval', id: replay.id, allow: true });
    await until(() => find('approval_done', 'id', replay.id));

    // Existing firmware voice messages submit into the same observed chat.
    state = { ...state, state: 'done', reply: '已完成。' };
    await until(() => find('text', 'd', '已完成。'));
    send(device, { t: 'audio_start' });
    send(device, { t: 'pcm', b64: Buffer.alloc(2048).toString('base64') });
    send(device, { t: 'audio_end' });
    await until(() => calls.find(call => call.action === 'sendPrompt'));
    assert.deepEqual(calls.slice(-3).map(call => [call.action, call.data.text]),
        [['focusPrompt', '继续'], ['pastePrompt', '继续'], ['sendPrompt', '继续']]);

    for (const allow of [true, false]) {
        const start = messages.length;
        const text = allow ? 'keep.txt' : 'undo.txt';
        state = { ...state, edits: { key: text, text, count: 1 } };
        const card = await until(() => find('edits', 'text', text, start));
        assert.equal(card.tool, '1');
        send(device, { t: 'edit_decision', allow });
        await until(() => find('edits_done', undefined, undefined, start));
        assert.equal(calls.at(-1).action, 'edit');
        assert.equal(calls.at(-1).data.allow, allow);
    }

    state = { ...state, state: 'error' };
    await until(() => find('state', 's', 'error'));
});
