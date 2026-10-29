// The AI tools' plumbing: the protocol an AI app speaks, and the keyed
// channel into the running shell.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TOOLS } from '../mcp/catalogue.js';
import { callChannel, CHANNEL_FILE, openChannel } from '../mcp/channel.js';
import { createServer, PROTOCOL_VERSIONS } from '../mcp/protocol.js';

test('the protocol answers initialize, ping, tools/list and tools/call only', async () => {
    const server = createServer({ name: 'rutba-crm', version: '1.0.0', tools: { list: () => TOOLS, call: async (n) => ({ content: [{ type: 'text', text: n }] }) } });
    const init = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
    assert.equal(init.result.protocolVersion, '2024-11-05');
    assert.equal((await server.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999' } })).result.protocolVersion, PROTOCOL_VERSIONS[0]);
    assert.deepEqual((await server.handle({ jsonrpc: '2.0', id: 3, method: 'ping' })).result, {});
    assert.equal((await server.handle({ jsonrpc: '2.0', id: 4, method: 'tools/list' })).result.tools.length, TOOLS.length);
    assert.equal((await server.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'app_status' } })).result.content[0].text, 'app_status');
    assert.equal((await server.handle({ jsonrpc: '2.0', id: 6, method: 'resources/list' })).error.code, -32601);
    assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
    assert.equal((await server.handle({ id: 7 })).error.code, -32600);
});

test('every tool has a schema, and only click writes', async () => {
    const { WRITES } = await import('../mcp/catalogue.js');
    for (const t of TOOLS) assert.equal(t.inputSchema.type, 'object', t.name);
    assert.deepEqual([...WRITES], ['click']);
});

test('the channel answers its own run only, and is gone once closed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rutba-channel-'));
    try {
        const channel = await openChannel({ dir, handle: async (method, params) => ({ method, echo: params.x }) });
        assert.deepEqual(await callChannel(dir, 'call', { x: 7 }), { method: 'call', echo: 7 });

        const file = path.join(dir, CHANNEL_FILE);
        const info = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify({ ...info, key: 'f'.repeat(48) }));
        await assert.rejects(callChannel(dir, 'call', {}), /key/);
        fs.writeFileSync(file, JSON.stringify(info));

        channel.close();
        assert.ok(!fs.existsSync(file));
        await assert.rejects(callChannel(dir, 'call', {}), /closed/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
