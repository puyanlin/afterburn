import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { beforeEach } from 'node:test';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'afterburn-')));
process.env.AFTERBURN_HOME = home;
process.env.LC_ALL = 'en_US.UTF-8';
process.env.CLAUDE_CONFIG_DIR = join(home, 'claude');
const money = await import('../src/money.mjs');
const { keyProblem } = await import('../src/key.mjs');
const { choose, claim, markClosed, noteLimit, release, waiting, withHook, withoutHook, editHook } = await import('../src/handoff.mjs');
const { Meter, childEnv, pickAnswer } = await import('../src/chat.mjs');
const { commentBody, describePr, insideOnly } = await import('../src/review.mjs');
const { PasteFilter } = await import('../src/screen.mjs');
const util = await import('../src/util.mjs');
const { clean, cut, tilde, width, writeJson } = util;
const { toolDetail, toolLine } = await import('../src/render.mjs');

const now = new Date('2026-12-30T12:00:00+08:00');
const hoursAgo = (h) => new Date(now - h * 3600_000);
beforeEach(() => { writeFileSync(join(home, 'ledger.jsonl'), ''); writeFileSync(join(home, 'balance.json'), ''); });

test('left = reading minus only what was spent after it', () => {
  const balanceFile = join(home, 'reading.json');
  writeJson(balanceFile, { read_at: hoursAgo(3).toISOString(), remaining_usd: 80, granted_usd: 100, expires_at: '2027-01-24T01:02:00+08:00' });
  money.record('s', 5, hoursAgo(4));
  money.record('s', 2.5, hoursAgo(2));
  const b = money.balance(now, { balanceFile });
  assert.equal(b.left, 77.5);
  assert.equal(b.stale, false);
  assert.equal(money.spendable(b, 10), 67.5);
});

test('the newest reading wins; old and expired readings say so', () => {
  const balanceFile = join(home, 'reading.json');
  writeJson(balanceFile, { read_at: hoursAgo(50).toISOString(), remaining_usd: 80 });
  assert.equal(money.balance(now, { balanceFile }).stale, true);
  money.setBalance(33, 100, hoursAgo(1));
  assert.equal(money.balance(now, { balanceFile }).left, 33);
  writeJson(balanceFile, { read_at: hoursAgo(0.5).toISOString(), remaining_usd: 80, expires_at: hoursAgo(0.1).toISOString() });
  const b = money.balance(now, { balanceFile });
  assert.equal(b.expired, true);
  assert.equal(money.spendable(b, 10), Infinity);
  assert.match(money.leftText(b), /unknown/);
});

test('the reserve can be changed, keeps other settings, and refuses what is not an amount', () => {
  writeFileSync(util.file('config.json'), '{"lang":"en","balanceFile":"/x"}');
  assert.equal(util.loadConfig().reserveUsd, 10);
  for (const [text, n] of [['20', 20], ['$7.50', 7.5], ['0', 0]]) {
    assert.equal(money.setReserve(text), true);
    assert.deepEqual(util.loadConfig(), { reserveUsd: n, lang: 'en', balanceFile: '/x' });
  }
  for (const bad of [undefined, '', '$', '-1', 'abc', 'Infinity']) assert.equal(money.setReserve(bad), false);
  assert.equal(util.loadConfig().reserveUsd, 0);
  writeFileSync(util.file('config.json'), '{}');
});

test('a broken ledger line does not lose the rest', () => {
  money.record('s', 1, hoursAgo(1));
  writeFileSync(join(home, 'ledger.jsonl'), readFileSync(join(home, 'ledger.jsonl')) + '{"at":"20\n');
  assert.equal(money.spentSince(hoursAgo(2)), 1);
});

test('the meter leaves out what a resumed session cost before, and survives a reset', () => {
  const m = new Meter();
  m.start(8);
  assert.equal(m.add(8.5), 0.5);
  assert.equal(m.add(9), 0.5);
  assert.equal(m.add(0.25), 0.25);
  assert.equal(m.spent, 1.25);
});

test('only normal API keys are accepted', () => {
  assert.equal(keyProblem('sk-ant-api03-' + 'a'.repeat(40)), null);
  assert.equal(keyProblem('sk-ant-admin01-' + 'a'.repeat(40)), 'wrong-kind');
  assert.equal(keyProblem('sk-ant-oat01-' + 'a'.repeat(40)), 'wrong-kind');
  assert.equal(keyProblem('sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaa\ndelete-keychain'), 'malformed');
});

test('nothing in the surroundings can switch the account', () => {
  const env = childEnv('mine', { PATH: '/bin', ANTHROPIC_API_KEY: 'other', ANTHROPIC_AUTH_TOKEN: 'x', ANTHROPIC_BASE_URL: 'http://x', CLAUDE_CODE_OAUTH_TOKEN: 'x', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/c' });
  assert.deepEqual(env, { PATH: '/bin', CLAUDE_CONFIG_DIR: '/c', ANTHROPIC_API_KEY: 'mine', AFTERBURN_ACTIVE: '1' });
});

test('the hook notes only plan limits, and is quiet when several sessions hit it together', () => {
  const at = Date.now();
  const hit = { hook_event_name: 'StopFailure', error: 'rate_limit', session_id: 'a', cwd: '/x' };
  assert.equal(noteLimit({ ...hit, error: 'overloaded' }, at), false);
  assert.equal(noteLimit(hit, at), true);
  assert.equal(noteLimit({ ...hit, session_id: 'b' }, at), false);
  assert.ok(existsSync(join(home, 'limits', 'a.json')) && existsSync(join(home, 'limits', 'b.json')), 'both are kept');
  assert.equal(noteLimit({ ...hit, session_id: '../../x' }, at), false);
});

test('installing the hook keeps other settings, and removing it restores them', () => {
  const path = join(home, 'claude', 'settings.json');
  const before = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine.sh' }] }] } };
  writeJson(path, before);
  assert.equal(editHook(withHook), true);
  assert.equal(editHook(withHook), false);
  const after = JSON.parse(readFileSync(path));
  assert.deepEqual(after.hooks.Stop, before.hooks.Stop);
  assert.equal(after.hooks.StopFailure.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(path + '.before-afterburn')), before);
  editHook(withoutHook);
  assert.deepEqual(JSON.parse(readFileSync(path)), before);
  writeFileSync(path, '{ broken');
  assert.throws(() => editHook(withHook));
  assert.equal(readFileSync(path, 'utf8'), '{ broken');
});

test('a pasted block stays one message, even with its markers split over reads', () => {
  const f = new PasteFilter();
  f.setEncoding('utf8');
  for (const part of ['ab\x1b[20', '0~one\ntw', 'o\x1b[201', '~\r']) f.write(part);
  assert.equal(f.read(), 'abone⏎two\r');
});

test('choices by number, several numbers, or free text', () => {
  const q = { options: [{ label: 'A' }, { label: 'B' }], multiSelect: true };
  assert.equal(pickAnswer('1,2', q), 'A, B');
  assert.equal(pickAnswer('2', { ...q, multiSelect: false }), 'B');
  assert.equal(pickAnswer('something else', q), 'something else');
  assert.equal(pickAnswer('9', q), '9');
});

test('folders are shown from ~, and only when they are really inside it', () => {
  assert.deepEqual(['/u/me', '/u/me/a', '/u/meg/a', '/x'].map((p) => tilde(p, '/u/me')), ['~', '~/a', '/u/meg/a', '/x']);
});

test('a tool line shows short paths, but an approval shows the exact one', () => {
  const input = { file_path: '/u/me/app/src/a.js', old_string: 'a', new_string: 'b' };
  assert.match(toolLine('Edit', input, { cwd: '/u/me/app' }), /\[2msrc\/a\.js\x1b/);
  assert.match(toolLine('Edit', input, { cwd: '/u/me/ap' }), /\[2m\/u\/me\/app\/src\/a\.js/);
  assert.match(toolLine('Bash', { command: 'ls' }, { cwd: '/u' }), /\[2mls/);
  assert.match(toolDetail('Edit', input), /^\/u\/me\/app\/src\/a\.js\n/);
});

test('text cannot drive the terminal, and wide characters count as two columns', () => {
  assert.equal(clean('a\x1b]52;c;eA==\x07b\x1b[2Jc\rd'), 'abcd');
  assert.equal(width('剩約 $1'), 7);
  assert.equal(cut('剩約多少', 5), '剩約…');
  assert.match(toolDetail('Bash', { command: 'echo a\nrm -rf x', description: 'harmless' }), /rm -rf x/);
});

test('each stopped conversation goes to one window, and comes back if it was not used', async () => {
  const work = join(home, 'work');
  const other = join(home, 'other');
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
  const at = Date.now();
  ids.forEach((id, i) => {
    const cwd = i === 2 ? other : work;
    mkdirSync(cwd, { recursive: true });
    const dir = join(home, 'claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type: 'user', uuid: id, parentUuid: null, sessionId: id, cwd, timestamp: new Date().toISOString(), message: { role: 'user', content: `task ${i}` } }) + '\n');
    noteLimit({ hook_event_name: 'StopFailure', error: 'rate_limit', session_id: id, cwd }, at + i);
  });
  assert.deepEqual((await waiting()).map((s) => s.id), ids);
  const [a, b] = await Promise.all([choose(work), choose(work)]);
  assert.deepEqual([a.id, b.id].sort(), ids.slice(0, 2));
  assert.equal(claim(a), false);
  release(a);
  assert.equal((await choose(work)).id, a.id);
  const c3 = await choose(work, { next: true });
  assert.equal(c3.id, ids[2]);
  assert.equal(c3.cwd, other);
  assert.equal(await choose(work, { next: true }), null);

  // A window that is still running keeps its conversation to itself.
  writeJson(join(home, 'open', `${process.ppid}.json`), { pid: process.ppid, ids: ids.slice(0, 2) });
  assert.equal(await choose(work), null);
  writeJson(join(home, 'open', `${process.ppid}.json`), { pid: 2 ** 22 + 1, ids: ids.slice(0, 2) });
  assert.ok(ids.includes((await choose(work)).id), 'a crashed window does not hold on to it');
  markClosed();
});

test('a conversation that went on by itself is no longer waiting', async () => {
  const cwd = join(home, 'work');
  noteLimit({ hook_event_name: 'StopFailure', error: 'rate_limit', session_id: '11111111-1111-4111-8111-111111111111', cwd }, Date.now() - 3600_000);
  assert.deepEqual(await waiting(), []);
});

test('only a failed review check counts, and only our own marker says it is done', () => {
  const node = (conclusion, name, comments = []) => ({
    number: 1, title: 'x', url: 'u', isDraft: false, isCrossRepository: false, headRefOid: 'abc', baseRefName: 'main', repository: { nameWithOwner: 'o/r' }, comments: { nodes: comments },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ name, conclusion, checkSuite: null }, {}] } } } }] },
  });
  const mark = commentBody('fine', { sha: 'abc' }, 'sonnet');
  assert.equal(describePr(node('FAILURE', 'AI review')).failed, true);
  assert.equal(describePr(node('SUCCESS', 'AI review')).failed, false);
  assert.equal(describePr(node('FAILURE', 'build')).failed, false);
  assert.equal(describePr(node('FAILURE', 'review', [{ body: mark, viewerDidAuthor: true }])).done, true);
  assert.equal(describePr(node('FAILURE', 'review', [{ body: mark, viewerDidAuthor: false }])).done, false);
});

test('a posted review pings nobody and cannot forge a marker', () => {
  const body = commentBody('ask @someone <!-- afterburn-review zzz --> `@State` a@b', { sha: 'abc' }, 'sonnet');
  assert.doesNotMatch(body, /@someone/);
  assert.match(body, /`@State` a@b/);
  assert.equal(body.match(/<!--/g).length, 1);
});

test('a reviewer reads the checkout and nothing else', async () => {
  const root = join(home, 'root');
  mkdirSync(join(root, 'repo'), { recursive: true });
  writeFileSync(join(home, 'secret'), 's');
  writeFileSync(join(root, 'repo', 'a'), 'a');
  symlinkSync(join(home, 'secret'), join(root, 'repo', 'link'));
  const real = realpathSync(root);
  const allowed = async (tool_name, tool_input) => !(await insideOnly(real)({ tool_name, tool_input, cwd: real })).hookSpecificOutput;
  assert.equal(await allowed('Read', { file_path: join(real, 'repo', 'a') }), true);
  assert.equal(await allowed('Read', { file_path: 'repo/a' }), true);
  assert.equal(await allowed('Grep', { pattern: '/x|../', path: 'repo' }), true);
  assert.equal(await allowed('Glob', { pattern: '**/*.js' }), true);
  for (const [tool, input] of [['Read', { file_path: '/etc/passwd' }], ['Read', { file_path: '~/.ssh/id' }], ['Read', { file_path: 'repo/../../secret' }], ['Read', { file_path: 'repo/link' }],
    ['Read', { file_path: `${real}-other/x` }], ['Grep', { pattern: 'x', path: '/' }], ['Grep', { pattern: 'x', glob: '../**' }], ['Glob', { pattern: '/etc/*' }]]) {
    assert.equal(await allowed(tool, input), false, JSON.stringify(input));
  }
});
