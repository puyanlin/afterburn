import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startFakeApi } from './fake-api.mjs';

const BIN = new URL('../bin/afterburn.mjs', import.meta.url).pathname;
const KEY = 'sk-ant-api03-' + 'f'.repeat(40);

test('stands in for a failed review: reads only the checkout, comments once', { timeout: 120000 }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'afterburn-rv-')));
  for (const d of ['bin', 'home', 'claude', 'origin']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'secret.txt'), 'TOP-SECRET');
  const git = (...a) => execFileSync('git', ['-C', join(root, 'origin'), '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(root, 'origin', 'a.js'), 'let a = 1;\n');
  git('add', '.'); git('commit', '-qm', 'one');
  git('checkout', '-qb', 'feature');
  writeFileSync(join(root, 'origin', 'a.js'), 'let a = 2;\n');
  symlinkSync(join(root, 'secret.txt'), join(root, 'origin', 'link'));
  git('add', '.'); git('commit', '-qm', 'two');
  const sha = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/pull/7/head', sha);
  git('config', 'uploadpack.allowFilter', 'true');

  const pr = { number: 7, title: 'Change a', url: 'https://github.com/o/r/pull/7', isDraft: false, isCrossRepository: false, headRefOid: sha, baseRefName: 'main', repository: { nameWithOwner: 'o/r' }, comments: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ name: 'review', conclusion: 'FAILURE', checkSuite: { workflowRun: { workflow: { name: 'AI review' } } } }] } } } }] } };
  writeFileSync(join(root, 'pr.json'), JSON.stringify(pr));
  // Stands in for GitHub: remembers comments, clones the local repository.
  writeFileSync(join(root, 'bin', 'gh'), `#!${process.execPath}
const fs = require('fs'), cp = require('child_process'), root = ${JSON.stringify(root)}, a = process.argv.slice(2), posted = root + '/posted.md';
const pr = JSON.parse(fs.readFileSync(root + '/pr.json'));
if (fs.existsSync(posted)) pr.comments.nodes.push({ viewerDidAuthor: true, body: fs.readFileSync(posted, 'utf8') });
if (a[0] === 'api') console.log(JSON.stringify({ data: { search: { nodes: [pr] }, repository: { pullRequest: pr } } }));
else if (a[1] === 'view') console.log(JSON.stringify({ url: pr.url }));
else if (a[1] === 'clone') cp.execFileSync('git', ['clone', ...a.slice(5), 'file://' + root + '/origin', a[3]]);
else if (a[1] === 'comment') { fs.appendFileSync(posted, fs.readFileSync(0)); console.log(pr.url + '#c1'); }
else process.exit(9);
`);
  chmodSync(join(root, 'bin', 'gh'), 0o755);

  let results = [];
  const api = await startFakeApi((body, n) => {
    results = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').map((b) => JSON.stringify(b.content));
    const cwd = /afterburn-review-\w+/.exec(JSON.stringify(body))?.[0];
    const at = cwd ? join(realpathSync(tmpdir()), cwd) : '.';
    return [
      { tool: { name: 'Read', input: { file_path: join(root, 'secret.txt') } } },
      { tool: { name: 'Read', input: { file_path: join(at, 'repo', 'link') } } },
      { tool: { name: 'Read', input: { file_path: join(at, 'change.diff') } } },
      { text: '`a.js:1` breaks. cc @someone' },
    ][n - 1] ?? { text: 'again' };
  });
  const afterburn = (...args) => new Promise((done) => {
    const p = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, LC_ALL: 'en_US.UTF-8', AFTERBURN_HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'claude'), AFTERBURN_API_KEY: KEY, AFTERBURN_BASE_URL: api.url }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('exit', (code) => done({ code, out }));
  });
  try {
    const refused = await afterburn('review');
    assert.equal(refused.code, 1, 'never posts without a yes');
    assert.equal(api.requests.length, 0);

    const { code, out } = await afterburn('review', '--yes');
    assert.equal(code, 0, out);
    if (process.env.SHOW) console.log(out, results);
    assert.equal(results.length, 3);
    assert.doesNotMatch(results.join('\n'), /TOP-SECRET/, 'nothing outside the checkout reaches the model');
    assert.match(results.join('\n'), /let a = 2/);
    const offered = api.requests.find((r) => r.main).body.tools.map((x) => x.name).filter((x) => x !== 'DeferredToolPlaceholder').sort();
    assert.deepEqual(offered, ['Glob', 'Grep', 'Read']);
    const posted = readFileSync(join(root, 'posted.md'), 'utf8');
    assert.match(posted, new RegExp(`afterburn-review ${sha}`));
    assert.match(posted, /`a\.js:1` breaks/);
    assert.doesNotMatch(posted, /@someone/);
    assert.ok(existsSync(join(root, 'home', 'ledger.jsonl')), 'the cost is in the ledger');

    const n = api.requests.length;
    assert.match((await afterburn('review', '--yes')).out, /No failed automatic reviews/);
    assert.match((await afterburn('review', '7')).out, /already reviewed/);
    assert.equal(api.requests.length, n);
  } finally { api.close(); }
});
