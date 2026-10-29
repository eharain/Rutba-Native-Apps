// An installed shell's start file for its AI tools: a real file beside the
// archive (resources\mcp\start.cjs, put there by build/dist.mjs), so an AI app
// can name it, which loads the tools' program from inside app.asar. As Rutba
// Office's resources\mcp\rutba-office-mcp.cjs does.
//
//   ELECTRON_RUN_AS_NODE=1 "Rutba CRM.exe" "<install>\resources\mcp\start.cjs"

const path = require('node:path');
const { pathToFileURL } = require('node:url');

const entry = path.join(__dirname, '..', 'app.asar', 'node_modules', '@rutba', 'shell-common', 'mcp', 'node.js');
import(pathToFileURL(entry).href)
    .then((m) => m.main(process.argv))
    .catch((err) => {
        process.stderr.write(`${(err && err.stack) || err}\n`);
        process.exit(1);
    });
