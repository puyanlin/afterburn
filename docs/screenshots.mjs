// Makes the README pictures: the real program in a terminal, against the fake API, with made-up projects.
// node docs/screenshots.mjs   (macOS with Google Chrome; costs nothing)
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import xterm from '@xterm/headless';
import { startFakeApi } from '../test/fake-api.mjs';

const at = (p) => new URL(p, import.meta.url).pathname;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const COLS = 104;
const COLORS = { 1: '#ff7b72', 2: '#7ee787', 3: '#e3b341', 4: '#79c0ff', 5: '#d2a8ff', 6: '#76e3ea', 7: '#e6edf3', 8: '#8b949e' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const SAY = {
  en: {
    locale: 'en_US.UTF-8', suffix: '',
    tasks: ['Fix the login redirect', 'Add CSV export to reports', 'Write the 2.0 release notes'],
    fixed: 'The redirect is fixed: signing in now returns people to the page they were on. **#42** passes.',
    more: 'merge it and delete the branch', merged: 'Merged **#42** and deleted `fix/login-redirect`.',
    pr: 'Remember the page before sign-in', picked: /Enter = carry on/, stalled: /afterburn review[\s\S]*#42/, asked: /\[Y\/n\]/,
    finding: 'Not ready to merge: one path loses the saved page.\n\n- `src/login.js:2` drops the query string, so filters are lost after sign-in. Save `location.href` instead.',
  },
  zh: {
    locale: 'zh_TW.UTF-8', suffix: '-zh',
    tasks: ['修好登入後跳錯頁的問題', '報表加上匯出 CSV', '寫 2.0 版的更新說明'],
    fixed: '修好了：登入後會回到原本那一頁。**#42** 的檢查全部通過。',
    more: '合併它，然後刪掉分支', merged: '已合併 **#42**，也刪掉 `fix/login-redirect` 了。',
    pr: '記住登入前的頁面', picked: /直接按 Enter/, stalled: /afterburn review[\s\S]*#42/, asked: /\[Y\/n\]/,
    finding: '還不能合併：有一種情況會弄丟原本的頁面。\n\n- `src/login.js:2` 沒存到網址的查詢字串，登入後篩選條件會不見。改存 `location.href`。',
  },
};

function html(term) {
  const b = term.buffer.active;
  const esc = (s) => s.replace(/[&<>]/g, (x) => `&#${x.charCodeAt(0)};`);
  const lines = [];
  for (let y = 0; y < b.length; y++) {
    const line = b.getLine(y);
    let out = '';
    for (let x = 0; x < COLS; x++) {
      const cell = line.getCell(x);
      if (!cell.getWidth()) continue;
      const color = cell.isFgPalette() ? COLORS[cell.getFgColor()] : null;
      const css = `${color ? `color:${color};` : ''}${cell.isDim() ? 'opacity:.6;' : ''}${cell.isBold() ? 'font-weight:700;' : ''}`;
      out += `<i style="width:${cell.getWidth()}ch;${css}">${esc(cell.getChars() || ' ')}</i>`;
    }
    lines.push(line.translateToString(true) ? out : '');
  }
  while (!lines.at(-1)) lines.pop();
  const height = lines.length * 22 + 40;
  return { height, page: `<meta charset="utf-8"><style>html{background:transparent}body{margin:0;box-sizing:border-box;height:${height}px;padding:20px 24px;border-radius:10px;background:#0d1117;color:#e6edf3;font:14px/22px Menlo,"PingFang TC",monospace}div{height:22px;white-space:pre}i{display:inline-block;font-style:normal;height:22px;vertical-align:top}</style>${lines.map((l) => `<div>${l}</div>`).join('')}` };
}

async function shoot(lang) {
  const say = SAY[lang];
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'afterburn-shots-')));
  const home = join(root, 'home');
  const config = join(home, '.config', 'afterburn');
  const work = ['shop-app', 'reports', 'website'].map((d) => join(home, d));
  for (const d of [...work, config, join(root, 'claude'), join(root, 'bin'), join(root, 'origin', 'src')]) mkdirSync(d, { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', join(root, 'origin'), '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }).trim();
  const login = (body) => writeFileSync(join(root, 'origin', 'src', 'login.js'), body);
  git('init', '-q', '-b', 'main'); login('go("/home");\n'); git('add', '.'); git('commit', '-qm', 'one');
  git('checkout', '-qb', 'fix'); login('const back = sessionStorage.back;\nsessionStorage.back = location.pathname;\ngo(back);\n'); git('add', '.'); git('commit', '-qm', 'two');
  const sha = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/pull/42/head', sha); git('config', 'uploadpack.allowFilter', 'true');
  const pr = { number: 42, title: say.pr, url: 'https://github.com/acme/shop-app/pull/42', isDraft: false, isCrossRepository: false, headRefOid: sha, baseRefName: 'main', repository: { nameWithOwner: 'acme/shop-app' }, comments: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ name: 'review', conclusion: 'FAILURE' }] } } } }] } };
  const prs = (list) => writeFileSync(join(root, 'prs.json'), JSON.stringify({ data: { search: { nodes: list } } }));
  prs([]);
  writeFileSync(join(root, 'bin', 'gh'), `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2), root = ${JSON.stringify(root)};
if (a[0] === 'api') console.log(fs.readFileSync(root + '/prs.json', 'utf8'));
else if (a[1] === 'clone') require('child_process').execFileSync('git', ['clone', ...a.slice(5), 'file://' + root + '/origin', a[3]]);
else if (a[1] === 'checks') console.log('build\\tpass\\t1m2s\\ntest\\tpass\\t2m31s');
else if (a[1] === 'merge') console.log('Merged pull request #42');
else if (a[1] === 'comment') { fs.readFileSync(0); console.log(${JSON.stringify(pr.url)} + '#issuecomment-1'); }
`);
  chmodSync(join(root, 'bin', 'gh'), 0o755);
  writeFileSync(join(root, 'claude', 'settings.json'), JSON.stringify({ model: 'opus', permissions: { defaultMode: 'acceptEdits', allow: ['Bash(gh pr:*)'] } }));
  writeFileSync(join(config, 'config.json'), JSON.stringify({ balanceFile: join(root, 'balance.json') }));

  let script = [];
  const api = await startFakeApi(() => script.shift() ?? { text: 'OK' });
  const running = new Set();
  const start = (cwd, args) => {
    const term = new xterm.Terminal({ cols: COLS, rows: 40, allowProposedApi: true, scrollback: 500 });
    term.write(`\x1b[36m~${cwd.slice(home.length)}\x1b[0m ❯ afterburn ${args.join(' ')}\r\n`);
    const child = spawn('python3', [at('../test/run_in_pty.py'), String(COLS), '40', process.execPath, at('../bin/afterburn.mjs'), ...args], { cwd, stdio: ['pipe', 'pipe', 'inherit'],
      env: { PATH: `${join(root, 'bin')}:${process.env.PATH}`, HOME: home, LC_ALL: say.locale, TERM: 'xterm-256color', AFTERBURN_HOME: config, CLAUDE_CONFIG_DIR: join(root, 'claude'), AFTERBURN_API_KEY: `sk-ant-api03-${'f'.repeat(40)}`, AFTERBURN_BASE_URL: api.url } });
    running.add(child);
    child.stdout.on('data', (d) => term.write(d));
    const exit = new Promise((r) => child.on('exit', r));
    const text = () => Array.from({ length: term.buffer.active.length }, (_, i) => term.buffer.active.getLine(i).translateToString(true)).join('\n');
    const see = async (what) => {
      for (const end = Date.now() + 30000; Date.now() < end; await wait(50)) if (what.test(text())) return wait(400);
      throw new Error(`never saw ${what}\n${text()}`);
    };
    return { see, exit, type: (s) => child.stdin.write(s), quit: () => { child.stdin.write('/exit\r'); return exit; }, picture: (name) => {
      const { page, height } = html(term);
      writeFileSync(join(root, `${name}.html`), page);
      execFileSync(CHROME, ['--headless', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2', '--default-background-color=00000000', `--user-data-dir=${join(root, 'chrome')}`, `--window-size=${Math.ceil(COLS * 8.43) + 48},${height}`, `--screenshot=${at(`./${name}${say.suffix}.png`)}`, `file://${join(root, `${name}.html`)}`], { stdio: 'ignore', timeout: 30000 });
    } };
  };

  try {
    // Three conversations that the plan limit stopped.
    await Promise.all(work.map(async (cwd, i) => { const p = start(cwd, ['new']); await p.see(/\/help/); p.type(`${say.tasks[i]}\r`); await p.see(/— \$/); await p.quit(); }));
    const ids = Object.fromEntries(readdirSync(join(root, 'claude', 'projects')).flatMap((d) => readdirSync(join(root, 'claude', 'projects', d)).filter((f) => f.endsWith('.jsonl')).map((f) => [work.find((w) => d.endsWith(w.split('/').at(-1))), f.slice(0, -6)])));
    const stop = (cwds) => { mkdirSync(join(config, 'limits'), { recursive: true }); cwds.forEach((cwd, i) => writeFileSync(join(config, 'limits', `${ids[cwd]}.json`), JSON.stringify({ sessionId: ids[cwd], cwd, at: Date.now() + i }))); };
    const money = () => {
      rmSync(join(config, 'ledger.jsonl'), { force: true });
      writeFileSync(join(root, 'balance.json'), JSON.stringify({ read_at: new Date().toISOString(), remaining_usd: 78.74, granted_usd: 100, expires_at: new Date(Date.now() + 20 * 86400_000).toISOString() }));
    };

    money(); stop([work[0]]);
    let p = start(work[0], []);
    await p.see(say.picked);
    script = [{ tool: { name: 'Bash', input: { command: 'gh pr checks 42', description: 'x' } } }, { text: say.fixed }];
    p.type('\r');
    await p.see(/— \$/);
    script = [{ tool: { name: 'Bash', input: { command: 'gh pr merge 42 --squash --delete-branch', description: 'x' } } }, { text: say.merged }];
    p.type(`${say.more}\r`);
    await p.see(/— \$[\s\S]*— \$/);
    p.picture('chat');
    await p.quit();

    money(); stop(work); prs([pr]);
    p = start(work[0], []);
    await p.see(say.stalled);
    p.picture('sessions');
    await p.quit();

    money();
    script = [{ text: say.finding }];
    p = start(work[0], ['review']);
    await p.see(say.asked);
    p.type('y\r');
    await p.exit; await wait(200);
    p.picture('review');
  } finally { api.close(); running.forEach((c) => c.kill()); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
}

const failed = (await Promise.allSettled(Object.keys(SAY).map(shoot))).filter((r) => r.status === 'rejected');
failed.forEach((r) => console.error(r.reason));
process.exit(failed.length ? 1 : 0);
