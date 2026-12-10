// Multi-suite bisection over main's first-parent merges, sharing one build per commit.
// Usage: node multi-bisect.mjs <bisectWorktree> <stateDir> <suites.json>
// suites.json: [{id, test (path without extension, e.g. tests/t18-postcommit-refusal.browser.test), case (case-name prefix), good (sha)}]
// Criterion per suite: the triage's first failing case. BAD = that case is "not ok"; GOOD = "ok"; otherwise SKIP.
import {execFileSync, spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync} from 'node:fs';
import path from 'node:path'; import {pathToFileURL} from 'node:url';
const [wt, stateDir, suitesFile] = process.argv.slice(2);
mkdirSync(stateDir, {recursive: true});
const log = m => { const l = new Date().toISOString() + ' ' + m; console.log(l); appendFileSync(path.join(stateDir, 'progress.log'), l + '\n'); };
const git = (...a) => execFileSync('git', a, {cwd: wt, encoding: 'utf8'}).trim();
const suites = JSON.parse(readFileSync(suitesFile, 'utf8'));
const list = git('rev-list', '--first-parent', '--reverse', '5542c1618ddbaff9b441c181944839b7a44364e7').split('\n'); // oldest -> newest
const idx = sha => { const full = git('rev-parse', sha); const i = list.indexOf(full); if (i < 0) throw new Error('NOT_FIRST_PARENT ' + sha); return i; };
const resultsFile = path.join(stateDir, 'results.json');
const results = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')) : {}; // sha -> {suiteId: GOOD|BAD|SKIP|..}
const save = () => writeFileSync(resultsFile, JSON.stringify(results, null, 1));
const st = suites.map(s => ({...s, lo: idx(s.good), hi: list.length - 1, skips: new Set()}));
for (const s of st) results[list[s.hi]] = {...(results[list[s.hi]] || {}), [s.id]: results[list[s.hi]]?.[s.id] ?? 'BAD'}; // HEAD known BAD from triage

function runCommit(sha, wanted) {
  const dir = path.join(stateDir, sha.slice(0, 8)); mkdirSync(dir, {recursive: true});
  log('CHECKOUT ' + sha.slice(0, 8) + ' for ' + wanted.map(s => s.id).join(','));
  git('checkout', '--quiet', '--detach', sha); git('clean', '-fdxq', '-e', 'node_modules');
  let r = spawnSync('npm', ['ci'], {cwd: wt, encoding: 'utf8', maxBuffer: 64 << 20});
  writeFileSync(path.join(dir, 'npm-ci.log'), (r.stdout || '') + (r.stderr || ''));
  if (r.status === 0) { r = spawnSync('npm', ['run', 'migration:build'], {cwd: wt, encoding: 'utf8', maxBuffer: 256 << 20}); writeFileSync(path.join(dir, 'build.log'), (r.stdout || '') + (r.stderr || '')); }
  const out = {};
  if (r.status !== 0) { log('BUILD_FAIL ' + sha.slice(0, 8)); for (const s of wanted) out[s.id] = 'SKIP_BUILD'; return out; }
  const tapCache = new Map();
  for (const s of wanted) {
    const report = path.join(dir, s.id);
    let tap = tapCache.get(s.test);
    if (tap === undefined) {
    const res = spawnSync(process.execPath, [path.join(stateDir, '..', 'run-one.mjs'), wt, report, s.test], {cwd: wt, encoding: 'utf8', env: process.env, maxBuffer: 64 << 20, timeout: 600_000});
    writeFileSync(path.join(dir, s.id + '.runner.log'), (res.stdout || '') + (res.stderr || ''));
    tap = '';
    try { const f = execFileSync('sh', ['-c', 'ls ' + JSON.stringify(report) + '/*.tap'], {encoding: 'utf8'}).trim().split('\n')[0]; tap = readFileSync(f, 'utf8'); } catch {}
    tapCache.set(s.test, tap);
    }
    const lines = tap.split('\n').filter(l => /^(not ok|ok) \d+ - /.test(l));
    const hit = lines.find(l => l.replace(/^(not ok|ok) \d+ - /, '').startsWith(s.case));
    out[s.id] = !hit ? (tap ? 'SKIP_CASE_ABSENT' : 'SKIP_NO_TAP') : hit.startsWith('ok') ? 'GOOD' : 'BAD';
    log('  ' + s.id + ' ' + out[s.id] + ' (' + lines.filter(l => l.startsWith('ok')).length + '/' + lines.length + ')');
  }
  return out;
}
// Verify good anchors first (they are assumptions).
const anchors = [...new Set(st.map(s => list[s.lo]))];
for (const a of anchors) {
  const want = st.filter(s => list[s.lo] === a && !results[a]?.[s.id]);
  if (want.length) { results[a] = {...(results[a] || {}), ...runCommit(a, want)}; save(); }
  for (const s of st.filter(s => list[s.lo] === a)) if (results[a][s.id] !== 'GOOD') { s.anchorFailed = results[a][s.id]; log('ANCHOR_NOT_GOOD ' + s.id + ' ' + results[a][s.id]); }
}
for (;;) {
  const open = st.filter(s => !s.anchorFailed).map(s => {
    // candidate indices strictly between lo and hi not skipped for this suite
    const c = []; for (let i = s.lo + 1; i < s.hi; i++) if (!s.skips.has(i)) c.push(i); return {s, c};
  }).filter(x => x.c.length);
  if (!open.length) break;
  open.sort((a, b) => b.c.length - a.c.length);
  const {c} = open[0]; const pick = c[Math.floor(c.length / 2)]; const sha = list[pick];
  const want = st.filter(s => !s.anchorFailed && s.lo < pick && pick < s.hi && !s.skips.has(pick) && !results[sha]?.[s.id]);
  if (want.length) { results[sha] = {...(results[sha] || {}), ...runCommit(sha, want)}; save(); }
  for (const s of st) {
    if (s.anchorFailed || !(s.lo < pick && pick < s.hi)) continue;
    const v = results[sha]?.[s.id];
    if (v === 'GOOD') s.lo = pick; else if (v === 'BAD') s.hi = pick; else s.skips.add(pick);
  }
}
const summary = st.map(s => ({id: s.id, anchorFailed: s.anchorFailed || null, lastGood: list[s.lo], firstBad: list[s.hi],
  skippedBetween: [...s.skips].filter(i => i > s.lo && i < s.hi).map(i => list[i]),
  firstBadSubject: git('log', '-1', '--format=%s', list[s.hi])}));
writeFileSync(path.join(stateDir, 'summary.json'), JSON.stringify(summary, null, 1));
log('DONE'); console.log(JSON.stringify(summary, null, 1));
