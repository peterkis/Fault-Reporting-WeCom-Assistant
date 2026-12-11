import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {BROWSER_CANDIDATES, browserExecutable} from '../app/server/src/p2-g1-browser-sessions.mjs';

test('P2-G1 validates the explicit browser before searching the ordered system candidates', t => {
  const previous = process.env.TS_MIGRATION_BROWSER_EXECUTABLE;
  const directory = mkdtempSync(join(tmpdir(), 'p2-g1-executable-'));
  t.after(() => {
    if (previous === undefined) delete process.env.TS_MIGRATION_BROWSER_EXECUTABLE;
    else process.env.TS_MIGRATION_BROWSER_EXECUTABLE = previous;
    rmSync(directory, {recursive: true, force: true});
  });
  const missing = join(directory, 'missing');
  const file = join(directory, 'non-executable-file');
  writeFileSync(file, '', {mode: 0o600});
  assert.deepEqual(BROWSER_CANDIDATES, [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/google/chrome/chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ]);

  process.env.TS_MIGRATION_BROWSER_EXECUTABLE = process.execPath;
  assert.equal(browserExecutable([file]), process.execPath);
  const invalid = {message: 'P2_G1_TEST_BROWSER_EXECUTABLE_INVALID'};
  for (const path of ['', 'relative-browser', missing, directory]) {
    process.env.TS_MIGRATION_BROWSER_EXECUTABLE = path;
    assert.throws(() => browserExecutable([process.execPath]), invalid);
  }
  process.env.TS_MIGRATION_BROWSER_EXECUTABLE = file;
  if (process.platform === 'win32') assert.equal(browserExecutable([process.execPath]), file);
  else assert.throws(() => browserExecutable([process.execPath]), invalid);

  delete process.env.TS_MIGRATION_BROWSER_EXECUTABLE;
  assert.equal(browserExecutable([missing, file, process.execPath]), file);
  assert.throws(() => browserExecutable([missing]), {message: 'P2_G1_TEST_BROWSER_REQUIRED'});
});
