// The AI tools one shell offers (D-2026-10-29-04: MCP in the shell, acting
// only as the signed-in person). Every tool works through the app's own
// window, as the person signed in there: it reads what the page shows and
// presses what the page offers, so it can do nothing that person could not
// do by hand, and nothing on any other host (the window is bound to its app's
// host, D-2026-10-29-06).
//
// Pure data: the MCP process lists these even while the shell is closed, and
// the shell's main process runs them (tools.js).

export const TOOLS = [
    {
        name: 'app_status',
        description: 'Which Rutba app this is, its host, and the page its window shows now (address and title). Call this first.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
        name: 'read_page',
        description: 'The text the app window shows now (or, with path, after opening that page of this app first), with its headings. Read-only.',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'A page of this app, starting with "/", e.g. "/contacts". Optional.' },
                maxChars: { type: 'integer', minimum: 500, maximum: 100000, description: 'Longest text to return (default 20000).' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'list_controls',
        description: "The buttons, links and form fields on the page now, each with a ref for click or fill. Links to other hosts are listed as such; the window never opens them. Password fields are listed without their value.",
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
        name: 'open_page',
        description: 'Open a page of this app in its window, by path ("/contacts?status=open"). Only this app\'s own host; nothing is saved.',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    },
    {
        name: 'fill',
        description: 'Type a value into a form field (by ref from list_controls), as the person would. Nothing is saved until a button is pressed. Never a password field.',
        inputSchema: {
            type: 'object',
            properties: { ref: { type: 'integer' }, value: { type: 'string' } },
            required: ['ref', 'value'],
            additionalProperties: false,
        },
    },
    {
        name: 'click',
        description: 'Press a button or link (by ref from list_controls). The person is asked in the app window first, every time, and the press happens only if they allow it.',
        inputSchema: { type: 'object', properties: { ref: { type: 'integer' } }, required: ['ref'], additionalProperties: false },
    },
    {
        name: 'screenshot',
        description: 'A picture of the app window as it is now. Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
];

export const WRITES = new Set(['click']);

export function instructions(profile) {
    return [
        `These tools work inside ${profile.name} on this computer (${profile.url}), as the person signed in there.`,
        'Start with app_status. Read with read_page and list_controls; move between pages with open_page.',
        'fill types into a field; click presses a control, and the person confirms each press in the app window.',
        `Nothing reaches a host other than the app's own, and nothing is done that the signed-in person could not do by hand.`,
    ].join(' ');
}
