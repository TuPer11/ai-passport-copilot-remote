'use strict';

const dgram = require('node:dgram');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { createWriteStream } = require('node:fs');
const { mkdir, mkdtemp, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { parseArgs, promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { chatPage } = require('./vscode-chat.cjs');

const discoverMessage = 'AIP-COPBridge-DISCOVER-V1';
const maxRecording = Math.ceil(16000 * 25 / 1024) * 2048;
const runFile = promisify(execFile);
const isWorkbench = target => target.type === 'page' &&
    /^vscode-file:\/\/vscode-app\/.*\/workbench(?:-dev)?\.html(?:[?#].*)?$/.test(target.url);

function utf8Chunks(text, limit) {
    const chunks = [];
    let part = '';
    let size = 0;
    for (const char of text) {
        const bytes = Buffer.byteLength(char);
        if (size + bytes > limit) {
            chunks.push(part);
            part = '';
            size = 0;
        }
        part += char;
        size += bytes;
    }
    if (part) chunks.push(part);
    return chunks;
}

class Workbench {
    constructor(port, windowTitle) {
        this.origin = `http://127.0.0.1:${port}`;
        this.windowTitle = windowTitle;
        this.pending = new Map();
        this.nextId = 0;
    }

    async connect() {
        const targets = await this.targets();
        const matches = this.windowTitle ? targets.filter(target => target.title.includes(this.windowTitle)) : targets;
        if (matches.length !== 1) throw new Error(matches.length ?
            '有多个 VS Code 窗口，请关闭其它窗口或指定 -WindowTitle。' : '正在等待 VS Code 工作台。');
        const url = new URL(matches[0].webSocketDebuggerUrl);
        if (url.origin !== this.origin.replace('http:', 'ws:')) throw new Error('调试端口地址不匹配。');
        const socket = new WebSocket(url);
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                socket.close();
                reject(new Error('连接 VS Code 工作台超时。'));
            }, 1500);
            socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
            socket.addEventListener('error', () => {
                clearTimeout(timer);
                reject(new Error('连接 VS Code 工作台失败。'));
            }, { once: true });
        });
        this.socket = socket;
        socket.addEventListener('close', () => {
            for (const pending of this.pending.values()) pending({ error: { message: 'VS Code 工作台已断开。' } });
        });
        socket.addEventListener('message', event => {
            const result = JSON.parse(event.data);
            this.pending.get(result.id)?.(result);
        });
    }

    async targets() {
        const response = await fetch(`${this.origin}/json/list`, { signal: AbortSignal.timeout(1000) });
        if (!response.ok) throw new Error('VS Code 调试端口未就绪。');
        const targets = await response.json();
        return Array.isArray(targets) ? targets.filter(isWorkbench) : [];
    }

    async evaluate(action, args) {
        if (this.socket?.readyState !== WebSocket.OPEN) {
            if (action !== 'snapshot') return false;
            await this.connect();
        }
        const id = ++this.nextId;
        const expression = `(${chatPage.toString()})(${JSON.stringify(action)},${JSON.stringify(args)})`;
        const response = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error('读取 VS Code 工作台超时。'));
            }, 1200);
            this.pending.set(id, result => {
                this.pending.delete(id);
                clearTimeout(timer);
                resolve(result);
            });
            try {
                this.socket.send(JSON.stringify({ id, method: 'Runtime.evaluate',
                    params: { expression, returnByValue: true, userGesture: action !== 'snapshot' } }));
            } catch (error) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(error);
            }
        });
        if (response.error || response.result?.exceptionDetails) {
            throw new Error('VS Code 页面读取失败，请检查版本和聊天面板。');
        }
        return response.result?.result?.value ?? null;
    }

    close() { this.socket?.close(); }
}

async function transcribe(chunks, python) {
    const pcm = Buffer.concat(chunks);
    const dir = await mkdtemp(join(tmpdir(), 'aipassport-'));
    try {
        const wav = Buffer.alloc(44);
        wav.write('RIFF');
        wav.writeUInt32LE(36 + pcm.length, 4);
        wav.write('WAVEfmt ', 8);
        wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20);
        wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(16000, 24);
        wav.writeUInt32LE(32000, 28);
        wav.writeUInt16LE(2, 32);
        wav.writeUInt16LE(16, 34);
        wav.write('data', 36);
        wav.writeUInt32LE(pcm.length, 40);
        const file = join(dir, 'recording.wav');
        await writeFile(file, Buffer.concat([wav, pcm]));
        const worker = join(__dirname, 'speech.py');
        const { stdout } = await runFile(python || 'py', python ? [worker, file] : ['-3', worker, file],
            { timeout: 45000, encoding: 'utf8', windowsHide: true });
        return JSON.parse(stdout).text.trim();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

async function createBridge(options, workbench, recognize = transcribe, log = console.log) {
    const udp = dgram.createSocket('udp4');
    const sockets = new Set();
    const seen = new Set();
    let peer;
    let published = {};
    let snapshot = null;
    let pendingApproval;
    let pendingEdits;
    let recording;
    let recognizing = false;
    let sending = false;
    let lastStatus;
    let timer;
    let closed = false;

    const send = (message, socket = peer) => {
        if (!socket || socket.destroyed) return false;
        if (socket.writableLength >= 65536) {
            socket.destroy();
            return false;
        }
        socket.write(`${JSON.stringify(message)}\n`);
        return true;
    };
    const toast = (message, socket) => send({ t: 'toast', text: message }, socket);
    const finish = (type, id) => send({ t: type, ...(id && { id }) });

    function publish(next) {
        const approval = next?.approval;
        const edits = next?.edits;
        const panel = next?.panel;
        if (pendingApproval && (pendingApproval.panel !== panel || pendingApproval.key !== approval?.key ||
            pendingApproval.text !== approval?.text || pendingApproval.actionable !== approval?.actionable ||
            (pendingApproval.actionable && pendingApproval.clickedAt && Date.now() - pendingApproval.clickedAt > 2000))) {
            if (finish('approval_done', pendingApproval.id)) log(`已发送撤卡 ${pendingApproval.id}`);
            pendingApproval = undefined;
        }
        if (pendingEdits && (pendingEdits.panel !== panel || pendingEdits.key !== edits?.key ||
            pendingEdits.text !== edits?.text || pendingEdits.turn !== next?.turn)) {
            if (finish('edits_done')) log('已发送文件改动撤卡。');
            pendingEdits = undefined;
        }

        const note = next ? '' : '请打开 VS Code Copilot 聊天';
        const state = next?.state ?? 'idle';
        if (published.state !== state || published.note !== note) send({ t: 'state', s: state, text: note });
        // Device retains up to 4095 bytes. Keep the latest complete Unicode characters.
        const reply = utf8Chunks(next?.reply ?? '', 280).slice(-14).join('');
        const resetReply = published.turn !== next?.turn || published.panel !== panel || published.session !== next?.session ||
            !reply.startsWith(published.reply ?? '');
        if (resetReply) send({ t: 'reply_start' });
        const delta = resetReply ? reply : reply.slice(published.reply?.length ?? 0);
        for (const d of utf8Chunks(delta, 280)) send({ t: 'text', d });
        published = { state, note, turn: next?.turn, panel, session: next?.session, reply };

        if (approval && !pendingApproval) {
            pendingApproval = { ...approval, panel, id: randomUUID(), clickedAt: 0 };
            if (send({ t: 'approval', id: pendingApproval.id, tool: 'Copilot', text: utf8Chunks(approval.text, 185)[0] })) {
                log(`已发送审批卡 ${pendingApproval.id}`);
            }
        }
        if (edits && !pendingEdits) {
            pendingEdits = { ...edits, panel, turn: next.turn, clickedAt: 0 };
            if (send({ t: 'edits', tool: String(edits.count), text: utf8Chunks(edits.text, 110)[0] })) {
                log(`已发送文件改动卡：${edits.count} 个文件。`);
            }
        }
    }

    async function poll() {
        try {
            snapshot = await workbench.evaluate('snapshot', { panel: snapshot?.panel });
            const status = snapshot ? '已连接 VS Code Copilot 聊天。' : '请在 VS Code 打开一个 Copilot 聊天面板。';
            if (lastStatus !== status) log(status);
            lastStatus = status;
        } catch (error) {
            snapshot = null;
            const status = error.cause?.code === 'ECONNREFUSED' ? '正在等待启用了桥接的 VS Code。' : error.message;
            if (status !== lastStatus) log(status);
            lastStatus = status;
        }
        if (closed) return;
        if (peer) publish(snapshot);
        timer = setTimeout(poll, 150);
    }

    async function prompt(socket, value, origin = snapshot) {
        const text = value.trim().replace(/\s+/g, ' ').slice(0, 1000);
        if (!text || sending || !origin || peer !== socket || snapshot?.panel !== origin.panel ||
            snapshot?.session !== origin.session || snapshot?.turn !== origin.turn) return toast('当前聊天不可发送', socket);
        sending = true;
        try {
            const args = { panel: origin.panel, session: origin.session, turn: origin.turn, text };
            for (const action of ['focusPrompt', 'pastePrompt']) {
                if (peer !== socket || !await workbench.evaluate(action, args)) {
                    return toast('请检查聊天输入框', socket);
                }
            }
            for (let attempt = 0; attempt < 6 && peer === socket; attempt++) {
                if (await workbench.evaluate('sendPrompt', args)) return;
                await delay(70);
            }
            toast('请检查聊天输入框', socket);
        } finally {
            sending = false;
        }
    }

    async function receive(socket, message) {
        if (peer !== socket) return;
        switch (message.t) {
        case 'approval': {
            const approval = pendingApproval;
            if (typeof message.allow !== 'boolean' || !approval || message.id !== approval.id || approval.clickedAt) break;
            approval.clickedAt = Date.now();
            try {
                if (approval.actionable && await workbench.evaluate('approve', { ...approval, allow: message.allow })) break;
            } catch { /* The next snapshot reconciles the card with VS Code. */ }
            toast('请在 VS Code 处理此审批', socket);
            break;
        }
        case 'edit_decision': {
            const edits = pendingEdits;
            if (typeof message.allow !== 'boolean' || !edits || edits.clickedAt) break;
            edits.clickedAt = Date.now();
            if (await workbench.evaluate('edit', { ...edits, allow: message.allow })) {
                log(message.allow ? '已在 VS Code 请求保留文件改动。' : '已在 VS Code 请求撤销文件改动。');
            } else {
                toast('请在 VS Code 检查改动', socket);
            }
            break;
        }
        case 'cmd':
            if (message.name === 'prompt' && typeof message.text === 'string') await prompt(socket, message.text);
            if (message.name === 'stop' && snapshot) await workbench.evaluate('stop', snapshot);
            break;
        case 'audio_start':
            recording = { chunks: [], size: 0, origin: snapshot };
            break;
        case 'pcm': {
            if (!recording || typeof message.b64 !== 'string' || message.b64.length > 32768) break;
            const chunk = Buffer.from(message.b64, 'base64');
            if (recording.size + chunk.length > maxRecording) {
                recording = undefined;
                toast('录音太长', socket);
                break;
            }
            recording.size += chunk.length;
            recording.chunks.push(chunk);
            break;
        }
        case 'audio_cancel':
            recording = undefined;
            break;
        case 'audio_end': {
            const audio = recording;
            recording = undefined;
            if (!audio || audio.size < 1600 || audio.size % 2 || recognizing) break;
            recognizing = true;
            try {
                const text = await recognize(audio.chunks, options.python);
                if (socket !== peer) break;
                if (!text) return toast('没听清，请再试一次', socket);
                send({ t: 'stt', text: utf8Chunks(text, 180)[0] }, socket);
                await prompt(socket, text, audio.origin);
            } catch {
                log('语音识别失败。请运行 speech.py --check 检查 Python、sherpa-onnx 和模型。');
                toast('语音识别失败', socket);
            } finally {
                recognizing = false;
            }
            break;
        }
        }
    }

    const server = net.createServer(socket => {
        if (socket.remoteAddress !== options.device || peer) return socket.destroy();
        sockets.add(socket);
        socket.setNoDelay(true);
        socket.setKeepAlive(true, 5000);
        const handshake = setTimeout(() => socket.destroy(), 3000);
        let buffer = '';
        socket.setEncoding('utf8');
        socket.on('data', data => {
            buffer += data;
            let end;
            while ((end = buffer.indexOf('\n')) !== -1) {
                if (end > 40000) return socket.destroy();
                const line = buffer.slice(0, end);
                buffer = buffer.slice(end + 1);
                let message;
                try { message = JSON.parse(line); } catch { continue; }
                if (!message || typeof message !== 'object') continue;
                if (peer !== socket) {
                    if (peer || message.t !== 'hello' || (message.proto !== undefined && message.proto !== 1)) {
                        socket.destroy();
                        return;
                    }
                    clearTimeout(handshake);
                    peer = socket;
                    published = {};
                    pendingApproval = pendingEdits = undefined;
                    log(`AI Passport 已连接 ${socket.remoteAddress}`);
                    publish(snapshot);
                } else {
                    receive(socket, message).catch(() => toast('VS Code 操作失败', socket));
                }
            }
            if (buffer.length > 40000) socket.destroy();
        });
        socket.on('error', () => socket.destroy());
        socket.on('close', () => {
            sockets.delete(socket);
            clearTimeout(handshake);
            if (peer === socket) {
                peer = undefined;
                recording = undefined;
                log('AI Passport 已断开。');
            }
        });
    });

    udp.on('message', (data, remote) => {
        if (data.toString() !== discoverMessage) return;
        if (!seen.has(remote.address)) {
            seen.add(remote.address);
            log(`发现设备广播 ${remote.address}`);
        }
        if (remote.address === options.device) {
            udp.send(JSON.stringify({ t: 'bridge', port: server.address().port }), remote.port, remote.address);
        }
    });
    const close = () => {
        closed = true;
        clearTimeout(timer);
        workbench.close();
        for (const socket of sockets) socket.destroy();
        if (server.listening) server.close();
        try { udp.close(); } catch { /* UDP bind did not complete. */ }
    };
    try {
        if (options.device) await new Promise((resolve, reject) => {
            server.once('error', reject).listen(options.tcp, '0.0.0.0', resolve);
        });
        await new Promise((resolve, reject) => udp.once('error', reject).bind(options.udp, '0.0.0.0', resolve));
    } catch (error) {
        close();
        throw error;
    }
    if (options.device) void poll();
    return { close, udp: udp.address().port, tcp: server.address()?.port };
}

async function main() {
    const { values } = parseArgs({ options: {
        'device-ip': { type: 'string' }, 'devtools-port': { type: 'string', default: '27183' },
        'window-title': { type: 'string' }, python: { type: 'string' }, discover: { type: 'boolean' },
        'wait-for-vscode': { type: 'boolean' }, 'log-file': { type: 'string' },
    } });
    const device = values['device-ip'];
    const port = Number(values['devtools-port']);
    if ((!values.discover && !net.isIPv4(device ?? '')) || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('请指定设备 IPv4 地址，或用 --discover 查找设备。');
    }
    let logFile;
    if (values['log-file']) {
        try {
            await mkdir(dirname(values['log-file']), { recursive: true });
            logFile = createWriteStream(values['log-file'], { flags: 'a' });
            logFile.on('error', error => {
                console.error(`桥接日志不可写：${error.message}`);
                logFile = undefined;
            });
        } catch (error) {
            console.error(`桥接日志目录不可用：${error.message}`);
        }
    }
    const log = line => {
        if (logFile) logFile.write(`${new Date().toISOString()} ${line}\n`);
        else console.log(line);
    };
    const workbench = new Workbench(port, values['window-title']);
    const shutdown = new AbortController();
    let bridge;
    const stop = () => { shutdown.abort(); bridge?.close(); logFile?.end(); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
        if (values['wait-for-vscode']) {
            log('后台桥接正在等待 VS Code。');
            while (!shutdown.signal.aborted) {
                const targets = await workbench.targets().catch(() => []);
                if (targets.length) break;
                await delay(1000, undefined, { signal: shutdown.signal });
            }
        }
        if (shutdown.signal.aborted) return;
        bridge = await createBridge({ device: values.discover ? undefined : device,
            tcp: 27182, udp: 45678, python: values.python }, workbench, undefined, log);
        if (shutdown.signal.aborted) return bridge.close();
        log(values.discover ? '正在寻找 AI Passport，退出请按 Ctrl+C。' :
            `桥接运行中，设备 ${device}，TCP ${bridge.tcp} / UDP ${bridge.udp}。`);
    } catch (error) {
        if (shutdown.signal.aborted) return;
        log(error.message);
        logFile?.end();
        process.exitCode = 1;
    }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { createBridge, Workbench, utf8Chunks };
