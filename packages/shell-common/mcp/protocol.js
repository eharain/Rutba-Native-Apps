// The Model Context Protocol over standard input and output, as an AI app on
// this computer speaks it when it starts the shell's AI tools (mcp/node.js).
// Taken from Rutba Office (apps/desktop/main/mcp/protocol.js, Tech Style's
// own code, 2026-10-16), with the shell's names.
//
// One JSON-RPC 2.0 message a line, each way. The server answers initialize,
// ping, tools/list and tools/call, and ignores the notifications it is sent;
// nothing else is offered, so nothing else is asked of it.

export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

/**
 * `handle(message)` answers one parsed message with the reply to send, or
 * null for a notification. `tools` is { list(), call(name, args) }.
 */
export function createServer({ name, version = '0.0.0', tools, instructions = '' }) {
    const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
    const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

    async function handle(msg) {
        if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return fail(msg?.id ?? null, -32600, 'Not a JSON-RPC 2.0 message.');
        const { id, method, params } = msg;
        if (id === undefined || id === null) return null;
        try {
            switch (method) {
                case 'initialize': {
                    const asked = params?.protocolVersion;
                    return ok(id, {
                        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
                        capabilities: { tools: { listChanged: false } },
                        serverInfo: { name, version },
                        ...(instructions ? { instructions } : {}),
                    });
                }
                case 'ping':
                    return ok(id, {});
                case 'tools/list':
                    return ok(id, { tools: await tools.list() });
                case 'tools/call':
                    return ok(id, await tools.call(params?.name, params?.arguments || {}));
                default:
                    return fail(id, -32601, `${name} does not answer ${method}.`);
            }
        } catch (err) {
            return fail(id, -32603, String(err?.message || err));
        }
    }
    return { handle };
}

/** Serve `server` on two streams: a line in, a line out, in the order asked. Resolves when `input` ends. */
export function serve(server, input, output) {
    return new Promise((resolve) => {
        let buffered = '';
        let chain = Promise.resolve();
        const reply = (obj) => {
            if (obj) output.write(`${JSON.stringify(obj)}\n`);
        };
        input.setEncoding?.('utf8');
        input.on('data', (chunk) => {
            buffered += chunk;
            let at = buffered.indexOf('\n');
            while (at >= 0) {
                const line = buffered.slice(0, at).trim();
                buffered = buffered.slice(at + 1);
                if (line) {
                    let msg = null;
                    try {
                        msg = JSON.parse(line);
                    } catch {
                        chain = chain.then(() => reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'That line is not JSON.' } }));
                    }
                    if (msg) chain = chain.then(() => server.handle(msg)).then(reply);
                }
                at = buffered.indexOf('\n');
            }
        });
        input.on('end', () => chain.then(() => resolve()));
    });
}
