// Usage: node run-one.mjs <root> <reportDir> <testPathWithoutExt>  — runs one routed entry (.mts or .mjs) via runSelection.
import path from 'node:path'; import {pathToFileURL} from 'node:url';
const [root, reportDir, stem] = process.argv.slice(2);
const {runSelection} = await import(pathToFileURL(path.join(root, '.build/tools/run-tests.mjs')).href);
const {loadRoutes} = await import(pathToFileURL(path.join(root, '.build/tools/routing.mjs')).href);
const routes = loadRoutes(root);
const entry = routes.entries.find(v => v.path === stem + '.mts') ?? routes.entries.find(v => v.path === stem + '.mjs');
if (!entry) { console.log('ENTRY_NOT_ROUTED ' + stem); process.exit(3); }
try { console.log('COUNTS ' + JSON.stringify(runSelection(root, {label: 'bisect', flags: [], entries: [entry]}, {reportDir}))); }
catch (e) { console.log('FAIL ' + String(e?.message).slice(0, 200)); process.exit(1); }
