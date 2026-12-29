import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import xterm from '@xterm/headless';
import { startFakeApi } from './fake-api.mjs';

const BIN = new URL('../bin/afterburn.mjs', import.meta.url).pathname;
const PTY = new URL('./run_in_pty.py', import.meta.url).pathname;
const KEY = 'sk-ant-api03-' + 'f'.repeat(40);

function place() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'afterburn-e2e-')));
  for (const d of ['home', 'claude', 'work']) mkdirSync(join(root, d));
  return root;
}

function run(root, api, args, extra = {}) {
  const term = new xterm.Terminal({ cols: 100, rows: 40, allowProposedApi: true, scrollback: 1000 });
  const env = { ...process.env, LC_ALL: 'en_US.UTF-8', TERM: 'xterm-256color', AFTERBURN_HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'claude'), AFTERBURN_API_KEY: KEY, AFTERBURN_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-ant-the-wrong-one', ...extra };
  const child = spawn('python3', [PTY, '100', '40', process.execPath, BIN, ...args], { cwd: join(root, 'work'), env, stdio: ['pipe', 'pipe', 'inherit'] });
  running.add(child);
  child.stdout.on('data', (d) => term.write(d));
  const exit = new Promise((r) => child.on('exit', r));
  const text = () => { const b = term.buffer.active; return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).join('\n').trimEnd(); };
  const see = async (what, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (what.test(text())) return text(); await new Promise((r) => setTimeout(r, 50)); }
    child.kill();
    throw new Error(`never saw ${what}\n${text()}`);
  };
  return { type: (s) => child.stdin.write(s), see, text, exit };
}

const running = new Set();
after(() => running.forEach((child) => child.kill()));

const ledger = (root) => { const p = join(root, 'home', 'ledger.jsonl'); return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map(JSON.parse) : []; };

test('talk, approve a command, quit, then pick it up again without being asked anything', { timeout: 180000 }, async () => {
  const root = place();
  const api = await startFakeApi((_b, n) => (n === 1 ? { tool: { name: 'Bash', input: { command: 'touch made-by-agent', description: 'x' } } } : { text: `Reply **${n}** 完成\nsecond line` }));
  try {
    await new Promise((r) => spawn(process.execPath, [BIN, 'balance', '50'], { env: { ...process.env, AFTERBURN_HOME: join(root, 'home') } }).on('exit', r));
    let p = run(root, api, ['new']);
    await p.see(/Type what you need/);
    p.type('make a file 中文\r');
    await p.see(/Allow\?[\s\S]*touch made-by-agent[\s\S]*y yes/);
    assert.equal(existsSync(join(root, 'work', 'made-by-agent')), false);
    p.type('y\r');
    let out = await p.see(/Reply 2 完成\nsecond line[\s\S]*— \$0\.84/);
    assert.equal(existsSync(join(root, 'work', 'made-by-agent')), true);
    assert.match(out, /burned \$0\.84 today \$0\.84 │ left \$49\.16/);
    assert.equal(out.match(/burned \$/g).length, 1, 'the status line must not leave copies behind:\n' + out);
    if (process.env.SHOW) console.log(out);
    p.type('/exit\r');
    assert.equal(await p.exit, 0);
    assert.match(p.text(), /claude --resume /);

    const before = api.requests.length;
    p = run(root, api, []);
    await p.see(/Picking up[\s\S]*Enter = carry on/);
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(api.requests.slice(before).map((r) => ({ main: r.main, model: r.body.model, max: r.body.max_tokens, say: JSON.stringify(r.body.messages).slice(-300) })), [], 'opening it must cost nothing');
    p.type('\r');
    out = await p.see(/— \$0\.42/);
    assert.match(out, /burned \$0\.42 today \$1\.26 │ left \$48\.74/);
    if (process.env.SHOW) console.log(out);
    p.type('\x1b[200~line one\nline two\x1b[201~');
    p.type('\r');
    out = await p.see(/burned \$0\.84 today \$1\.68/);
    assert.match(out, /› line one\n {2}line two/);
    assert.equal(out.match(/burned \$/g).length, 1, out);
    const last = JSON.stringify(api.requests.filter((r) => r.main).at(-1).body.messages);
    assert.match(last, /make a file 中文/);
    assert.match(last, /line one\\nline two/);
    p.type('/new\r');
    await new Promise((r) => setTimeout(r, 2500));
    p.type('hello\r');
    await p.see(/burned \$1\.26 today \$2\.10/);
    assert.doesNotMatch(JSON.stringify(api.requests.filter((r) => r.main).at(-1).body.messages), /line one/);
    p.type('\x03'); p.type('\x03');
    await p.exit;
    assert.ok(api.requests.every((r) => r.key === KEY && !r.auth), 'every request is paid by the afterburn key');
    assert.equal(ledger(root).reduce((n, r) => n + r.usd, 0).toFixed(2), '2.10');
  } finally { api.close(); }
});

test('stops at the reserve; saying no stops the command', { timeout: 120000 }, async () => {
  const root = place();
  const api = await startFakeApi((_b, n) => (n === 1 ? { tool: { name: 'Bash', input: { command: 'touch nope', description: 'x' } } } : { text: 'fine' }));
  const set = (n) => new Promise((r) => spawn(process.execPath, [BIN, 'balance', n], { env: { ...process.env, AFTERBURN_HOME: join(root, 'home') } }).on('exit', r));
  try {
    await set('10.50');
    let p = run(root, api, ['new', 'do it']);
    await p.see(/Allow\?/);
    p.type('not that one\r');
    await p.see(/\$0\.84/);
    assert.equal(existsSync(join(root, 'work', 'nope')), false);
    assert.match(JSON.stringify(api.requests.filter((r) => r.main).at(-1).body.messages), /not that one/);
    const n = api.requests.length;
    p.type('more\r');
    await p.see(/down to the \$10\.00 reserve/);
    assert.equal(api.requests.length, n);
    p.type('/reserve 5\r');
    await p.see(/Stops with \$5\.00 left\. Applies when you reopen/);
    p.type('/exit\r');
    await p.exit;
    p = run(root, api, ['new', 'again']);
    await p.see(/fine/);
    p.type('/reserve 50\r');
    await p.see(/Stops with \$50\.00 left\.(?! Applies)/);
    const m = api.requests.length;
    p.type('more\r');
    await p.see(/down to the \$50\.00 reserve/);
    assert.equal(api.requests.length, m);
    p.type('/exit\r');
    await p.exit;
    p = run(root, api, ['new']);
    assert.equal(await p.exit, 1);
    assert.match(p.text(), /Nothing left to burn/);
  } finally { api.close(); }
});
