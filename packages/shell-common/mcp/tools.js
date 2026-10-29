// The AI tools at work, in the shell's main process (catalogue.js lists them).
// Each one acts in the app's own window through an isolated world: it reads
// the page's DOM and presses its controls as the person would, and never
// touches the page's own scripts or its stored sign-in. Every call is kept in
// ai-tools-log.jsonl in the profile folder (the tool, the page path, whether
// it was done, how long it took; never what was read or typed).

import { dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { TOOLS, WRITES } from './catalogue.js';

const WORLD = 1029;

const SNIPPETS = {
    read: (max) => `(() => {
        const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim();
        const headings = [...document.querySelectorAll('h1, h2, h3')].map((h) => h.innerText.trim()).filter(Boolean).slice(0, 80);
        return { url: location.href, title: document.title, headings, text: text.slice(0, ${max}), truncated: text.length > ${max} };
    })()`,
    controls: `(() => {
        const seen = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
        const labelOf = (el) => {
            const by = el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
            return (el.getAttribute('aria-label') || (by && by.innerText) || (el.closest('label') && el.closest('label').innerText)
                || el.innerText || el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('name') || '').trim().replace(/\\s+/g, ' ').slice(0, 120);
        };
        const els = [...document.querySelectorAll('a[href], button, [role="button"], input:not([type="hidden"]), select, textarea')].filter(seen);
        window.__rutbaControls = els;
        return els.map((el, ref) => {
            const tag = el.tagName.toLowerCase();
            const c = { ref, kind: tag === 'a' ? 'link' : tag === 'button' || el.getAttribute('role') === 'button' || el.type === 'submit' || el.type === 'button' ? 'button' : 'field', label: labelOf(el) };
            if (el.disabled) c.disabled = true;
            if (tag === 'a') {
                const u = new URL(el.getAttribute('href'), location.href);
                c.path = u.origin === location.origin ? u.pathname + u.search : null;
                if (u.origin !== location.origin) c.otherHost = u.host;
            }
            if (c.kind === 'field') {
                c.type = tag === 'input' ? el.type : tag;
                if (el.type === 'password') c.value = '(password, never read)';
                else if (el.type === 'checkbox' || el.type === 'radio') c.checked = el.checked;
                else if (tag === 'select') { c.value = el.value; c.options = [...el.options].slice(0, 50).map((o) => o.value + (o.text && o.text !== o.value ? ' (' + o.text.trim() + ')' : '')); }
                else c.value = String(el.value || '').slice(0, 200);
            }
            return c;
        });
    })()`,
    describe: (ref) => `(() => {
        const el = (window.__rutbaControls || [])[${ref}];
        if (!el || !el.isConnected) return null;
        return { label: (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 120), password: el.type === 'password', path: location.pathname };
    })()`,
    fill: (ref, value) => `(() => {
        const el = (window.__rutbaControls || [])[${ref}];
        if (!el || !el.isConnected) return 'gone';
        if (el.type === 'password') return 'password';
        const tag = el.tagName.toLowerCase();
        el.focus();
        if (tag === 'select') { el.value = ${JSON.stringify(value)}; }
        else if (el.type === 'checkbox' || el.type === 'radio') { const want = /^(1|true|yes|on|checked)$/i.test(${JSON.stringify(value)}); if (el.checked !== want) el.click(); return 'ok'; }
        else {
            const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return 'ok';
    })()`,
    click: (ref) => `(() => {
        const el = (window.__rutbaControls || [])[${ref}];
        if (!el || !el.isConnected) return 'gone';
        el.click();
        return 'ok';
    })()`,
};

const text = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
const failure = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

/**
 * @param {{ profile: object, origins: object, getWindow: () => Electron.BrowserWindow|null, dataDir: string, confirm?: Function }} opts
 */
export function createTools({ profile, origins, getWindow, dataDir, confirm = null }) {
    const logFile = path.join(dataDir, 'ai-tools-log.jsonl');

    function log(entry) {
        try {
            fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
        } catch {
            /* a log that cannot be written stops nothing */
        }
    }

    async function ask(win, label, at) {
        if (confirm) return confirm({ label, path: at });
        const { response } = await dialog.showMessageBox(win, {
            type: 'question',
            buttons: ['Allow', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
            title: `${profile.name}: AI tools`,
            message: `An AI app wants to press "${label}".`,
            detail: `On ${at} in ${profile.name}, as you. Nothing is pressed unless you allow it.`,
        });
        return response === 0;
    }

    const run = (win, code) => win.webContents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]);

    function settle(win, ms = 20000) {
        return new Promise((resolve) => {
            const wc = win.webContents;
            const done = () => {
                clearTimeout(timer);
                wc.off('did-stop-loading', done);
                setTimeout(resolve, 300);
            };
            const timer = setTimeout(done, ms);
            wc.on('did-stop-loading', done);
        });
    }

    async function open(win, asked) {
        if (typeof asked !== 'string' || !asked.startsWith('/') || asked.startsWith('//')) throw new Error('A path of this app starts with one "/", e.g. "/contacts".');
        const url = new URL(asked, origins.app);
        if (url.origin !== origins.app) throw new Error('Only pages of this app.');
        const loaded = settle(win);
        win.loadURL(url.href);
        await loaded;
    }

    const impl = {
        async app_status(win) {
            const wc = win.webContents;
            return text({ app: profile.name, key: profile.key, host: origins.app, page: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading() });
        },
        async read_page(win, { path: at, maxChars } = {}) {
            if (at) await open(win, at);
            const max = Math.max(500, Math.min(100000, Number(maxChars) || 20000));
            return text(await run(win, SNIPPETS.read(max)));
        },
        async list_controls(win) {
            return text({ page: win.webContents.getURL(), controls: await run(win, SNIPPETS.controls) });
        },
        async open_page(win, { path: at }) {
            await open(win, at);
            return text({ page: win.webContents.getURL(), title: win.webContents.getTitle() });
        },
        async fill(win, { ref, value }) {
            const said = await run(win, SNIPPETS.fill(Number(ref), String(value ?? '')));
            if (said === 'password') return failure('That is a password field: the AI tools never type a password. The person types it.');
            if (said === 'gone') return failure('That control is no longer on the page: call list_controls again.');
            return text('Typed. Nothing is saved until a button is pressed.');
        },
        async click(win, { ref }) {
            const what = await run(win, SNIPPETS.describe(Number(ref)));
            if (!what) return failure('That control is no longer on the page: call list_controls again.');
            if (!(await ask(win, what.label || 'a control', what.path))) return failure(`The person did not allow pressing "${what.label}". Nothing was done.`);
            const loaded = settle(win, 8000);
            const said = await run(win, SNIPPETS.click(Number(ref)));
            if (said === 'gone') return failure('That control went before it could be pressed. Nothing was done.');
            await loaded;
            return text({ pressed: what.label, page: win.webContents.getURL(), title: win.webContents.getTitle() });
        },
        async screenshot(win) {
            const image = await win.webContents.capturePage();
            return { content: [{ type: 'image', data: image.toPNG().toString('base64'), mimeType: 'image/png' }] };
        },
    };

    return {
        list: () => TOOLS,
        async call(name, args) {
            if (!impl[name]) return failure(`${profile.name} has no tool named ${name}.`);
            const win = getWindow();
            if (!win || win.isDestroyed()) return failure(`${profile.name}'s window is closed.`);
            const started = Date.now();
            const at = (() => {
                try {
                    return new URL(win.webContents.getURL()).pathname;
                } catch {
                    return null;
                }
            })();
            try {
                const result = await impl[name](win, args || {});
                log({ tool: name, path: at, write: WRITES.has(name), done: !result.isError, ms: Date.now() - started });
                return result;
            } catch (err) {
                log({ tool: name, path: at, write: WRITES.has(name), done: false, ms: Date.now() - started });
                return failure(String(err?.message || err));
            }
        },
    };
}
