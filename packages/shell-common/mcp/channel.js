// The AI tools' way into the running shell of their app, as Rutba Office's
// tools reach its running copy (office apps/desktop/main/mcp/channel.js): a
// named pipe on Windows, a socket in the profile folder elsewhere, never a
// network port. The running shell writes ai-tools-channel.json in its profile
// folder while its AI tools are on: where the channel is, and a key made for
// this run. A request without that key is not answered. One JSON message a
// line each way: { id, key, method, params } in, { id, result } or
// { id, error } out.

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const CHANNEL_FILE = 'ai-tools-channel.json';

function lines(socket, onLine) {
    let buffered = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
        buffered += chunk;
        let at = buffered.indexOf('\n');
        while (at >= 0) {
            const line = buffered.slice(0, at).trim();
            buffered = buffered.slice(at + 1);
            if (line) onLine(line);
            at = buffered.indexOf('\n');
        }
    });
}

/**
 * Listen for the AI tools. `handle(method, params)` answers a request.
 * @returns {Promise<{ close(): void }>}
 */
export async function openChannel({ dir, handle }) {
    const key = crypto.randomBytes(24).toString('hex');
    const where = process.platform === 'win32'
        ? `\\\\.\\pipe\\rutba-desktop-${crypto.randomBytes(8).toString('hex')}`
        : path.join(dir, `ai-tools-${process.pid}.sock`);
    const server = net.createServer((socket) => {
        lines(socket, async (line) => {
            let msg;
            try {
                msg = JSON.parse(line);
            } catch {
                return;
            }
            const given = Buffer.from(String(msg.key ?? ''));
            const wanted = Buffer.from(key);
            if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) {
                socket.write(`${JSON.stringify({ id: msg.id, error: 'not this run\'s key' })}\n`);
                return;
            }
            try {
                socket.write(`${JSON.stringify({ id: msg.id, result: await handle(msg.method, msg.params || {}) })}\n`);
            } catch (err) {
                socket.write(`${JSON.stringify({ id: msg.id, error: String(err?.message || err) })}\n`);
            }
        });
        socket.on('error', () => {});
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(where, resolve);
    });
    const file = path.join(dir, CHANNEL_FILE);
    fs.writeFileSync(file, JSON.stringify({ where, key, pid: process.pid }), { mode: 0o600 });
    return {
        close() {
            server.close();
            try {
                const now = JSON.parse(fs.readFileSync(file, 'utf8'));
                if (now.key === key) fs.rmSync(file, { force: true });
            } catch {
                /* already gone */
            }
        },
    };
}

/** Ask the running shell. Rejects when it is not running or its AI tools are off. */
export function callChannel(dir, method, params, { timeoutMs = 60000 } = {}) {
    let info;
    try {
        info = JSON.parse(fs.readFileSync(path.join(dir, CHANNEL_FILE), 'utf8'));
    } catch {
        return Promise.reject(new Error('closed'));
    }
    return new Promise((resolve, reject) => {
        const socket = net.connect(info.where);
        const timer = setTimeout(() => {
            socket.destroy();
            reject(new Error('no answer in time'));
        }, timeoutMs);
        socket.on('error', () => {
            clearTimeout(timer);
            reject(new Error('closed'));
        });
        socket.on('connect', () => socket.write(`${JSON.stringify({ id: 1, key: info.key, method, params })}\n`));
        lines(socket, (line) => {
            clearTimeout(timer);
            socket.end();
            const msg = JSON.parse(line);
            if (msg.error) reject(new Error(msg.error));
            else resolve(msg.result);
        });
    });
}
