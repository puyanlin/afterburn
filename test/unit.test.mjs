import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { beforeEach } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'afterburn-'));
process.env.AFTERBURN_HOME = home;
process.env.LC_ALL = 'en_US.UTF-8';
process.env.CLAUDE_CONFIG_DIR = join(home, 'claude');
const money = await import('../src/money.mjs');
const { keyProblem } = await import('../src/key.mjs');
const { noteLimit, withHook, withoutHook, editHook } = await import('../src/handoff.mjs');
const { Meter, childEnv, pickAnswer } = await import('../src/chat.mjs');
const { PasteFilter } = await import('../src/screen.mjs');
const { clean, cut, width, writeJson } = await import('../src/util.mjs');
const { toolDetail } = await import('../src/render.mjs');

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
  assert.equal(noteLimit({ ...hit, cwd: '/y' }, at), false);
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

test('text cannot drive the terminal, and wide characters count as two columns', () => {
  assert.equal(clean('a\x1b]52;c;eA==\x07b\x1b[2Jc\rd'), 'abcd');
  assert.equal(width('剩約 $1'), 7);
  assert.equal(cut('剩約多少', 5), '剩約…');
  assert.match(toolDetail('Bash', { command: 'echo a\nrm -rf x', description: 'harmless' }), /rm -rf x/);
});
