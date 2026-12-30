#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { chat } from '../src/chat.mjs';
import { choose, editHook, noteLimit, notify, recent, release, waiting, settingsPath, withHook, withoutHook } from '../src/handoff.mjs';
import { checkKey, deleteKey, getKey, keyProblem, saveKey } from '../src/key.mjs';
import { review } from '../src/review.mjs';
import { report, reserveText, setBalance, setReserve } from '../src/money.mjs';
import { c, file, loadConfig, readJson, t, tilde, writeJson } from '../src/util.mjs';

const HELP = () => t(`afterburn — keep working on your Claude API credits when the plan limit is used up

  afterburn                 pick up this folder's latest conversation
  afterburn "do this"       same, and start on it right away
  afterburn new ["do this"] a fresh conversation
  afterburn next            pick up the next conversation the limit stopped, in any folder
  afterburn list            what the limit stopped, and recent ones here (then --resume ID)
  afterburn review          stand in for automatic PR reviews that failed
      [PR ...]              these ones, by URL or number
      --watch               keep looking every 5 minutes; --yes do not ask; --dry-run do not post
  afterburn cost            burned and left
  afterburn balance 82.50   tell it what the Console shows
  afterburn reserve 20      stop with this much left (default 10; 0 = burn it all)
  afterburn setup           API key, and a notification when the limit hits
      --balance-file PATH   a JSON file something else keeps up to date
      --no-hook             leave Claude's settings alone
  afterburn uninstall       remove the key and the hook

  --model NAME  --effort LEVEL  --mode MODE  --resume ID
  --all         also spend the reserve`, `afterburn — Claude 用量用完時，用 API 額度接著做

  afterburn                 接續這個資料夾最近的對話
  afterburn "做這件事"       同上，並直接開始做
  afterburn new ["做這件事"] 開新對話
  afterburn next            接下一個被用量卡住的對話，不限資料夾
  afterburn list            被用量卡住的，以及這裡最近的對話（再用 --resume ID）
  afterburn review          自動審查沒跑成的 PR，用陽春版補審
      [PR ...]              指定 PR 網址或編號
      --watch               每 5 分鐘看一次；--yes 不用問；--dry-run 只看不留言
  afterburn cost            燒多少、剩多少
  afterburn balance 82.50   告訴它 Console 上顯示的餘額
  afterburn reserve 20      剩這麼多就停手（預設 10；0 = 用到完）
  afterburn setup           設定 API key，以及用量用完時的通知
      --balance-file 路徑   由其他程式更新的餘額 JSON 檔
      --no-hook             不動 Claude 的設定
  afterburn uninstall       移除 key 和通知

  --model 名稱  --effort 等級  --mode 模式  --resume ID
  --all         連保留的額度也用掉`);

function askHidden(label) {
  return new Promise((done) => {
    process.stdout.write(label);
    const rl = readline.createInterface({ input: process.stdin, output: new Writable({ write: (_c, _e, cb) => cb() }), terminal: Boolean(process.stdin.isTTY) });
    let answer = '';
    rl.on('line', (l) => { answer = l.trim(); rl.close(); });
    rl.on('SIGINT', () => rl.close());
    rl.on('close', () => { process.stdout.write('\n'); done(answer); });
  });
}

async function setup(o) {
  if (o.reserve !== undefined && !setReserve(o.reserve)) throw new Error('--reserve 20');
  const config = readJson(file('config.json'), {});
  if (o['balance-file']) {
    const path = resolve(o['balance-file']);
    if (!Number.isFinite(readJson(path)?.remaining_usd)) throw new Error(t(`${path} has no remaining_usd`, `${path} 裡沒有 remaining_usd`));
    config.balanceFile = path;
  }
  writeJson(file('config.json'), config);

  if (!getKey()) {
    if (process.platform !== 'darwin') throw new Error(t('Set AFTERBURN_API_KEY to your API key.', '請把 API key 放進 AFTERBURN_API_KEY。'));
    console.log(t('Create a key in the Console organization that receives your credits:', '在收到 credit 的那個 Console 組織建立 key：'));
    console.log('  https://platform.claude.com/settings/keys');
    console.log(c.dim(t('A key in its own workspace with a spend limit keeps your other apps safe.', '建議放在獨立的 workspace 並設花費上限，才不會影響你的其他程式。')));
    const key = await askHidden(t('API key (hidden): ', '貼上 API key（不會顯示）：'));
    const problem = keyProblem(key);
    if (problem === 'wrong-kind') throw new Error(t('That is an admin key or a login token; a normal API key is needed.', '這是 Admin key 或登入權杖，要用一般的 API key。'));
    if (problem) throw new Error(t('That does not look like an API key.', '這看起來不是 API key。'));
    const refused = await checkKey(key);
    if (refused) throw new Error(`${t('The key was not accepted', 'key 沒有通過')}: ${refused}`);
    saveKey(key);
  }
  console.log(c.green(t('✓ API key ready', '✓ API key 可用')));
  if (!o['no-hook']) {
    editHook(withHook);
    console.log(c.green(t('✓ You will be notified when the plan limit hits', '✓ 用量用完時會跳通知')) + c.dim(` (${settingsPath()})`));
  }
  console.log(report(null));
}

async function hook() {
  // A hook must never get in Claude's way.
  try {
    let raw = '';
    for await (const chunk of process.stdin) raw += chunk;
    const input = JSON.parse(raw);
    if (noteLimit(input)) notify(input.cwd);
  } catch { /* nothing to note */ }
}

async function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' }, all: { type: 'boolean' },
      model: { type: 'string' }, effort: { type: 'string' }, mode: { type: 'string' }, resume: { type: 'string' },
      reserve: { type: 'string' }, 'balance-file': { type: 'string' }, 'no-hook': { type: 'boolean' },
      watch: { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, 'dry-run': { type: 'boolean' },
    },
  });
  const [cmd, ...rest] = positionals;
  if (o.help) return console.log(HELP());
  if (o.version) return console.log(readJson(new URL('../package.json', import.meta.url)).version);
  const cwd = process.cwd();
  switch (cmd) {
    case 'hook': return hook();
    case 'setup': return setup(o);
    case 'uninstall':
      deleteKey();
      if (existsSync(settingsPath())) editHook(withoutHook);
      return console.log(t(`Removed the key and the hook. Records stay in ${file('')}`, `已移除 key 和通知。花費紀錄還在 ${file('')}`));
    case 'cost': return console.log(report(null));
    case 'balance': {
      const n = Number(rest[0]?.replace('$', ''));
      if (!rest[0] || !(n >= 0)) throw new Error('afterburn balance 82.50');
      setBalance(n);
      return console.log(report(null));
    }
    case 'reserve':
      if (rest[0] !== undefined && !setReserve(rest[0])) throw new Error('afterburn reserve 20');
      return console.log(reserveText());
    case 'list': {
      for (const s of await waiting()) console.log(`${s.id}  ${c.yellow(t('stopped by the limit', '用量用完停下'))}  ${s.title}  ${c.dim(tilde(s.cwd))}`);
      for (const s of await recent(cwd)) console.log(`${s.id}  ${c.dim(new Date(s.at).toLocaleString())}  ${s.title}`);
      return;
    }
  }
  if (cmd === 'review') {
    if (!getKey()) await setup(o);
    process.exitCode = await review({ key: getKey(), targets: rest, watch: o.watch, yes: o.yes, dryRun: o['dry-run'], all: o.all, model: o.model, effort: o.effort });
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(t('afterburn needs a terminal.', 'afterburn 要在終端機裡執行。'));
  if (!getKey()) await setup(o);
  const fresh = cmd === 'new';
  const next = cmd === 'next';
  const words = (fresh || next ? rest : positionals).join(' ');
  let session = null;
  if (o.resume) {
    session = (await recent(cwd, 1000)).find((s) => s.id === o.resume);
    if (!session) throw new Error(t('No such conversation in this folder; see: afterburn list', '這個資料夾沒有這個對話，可以看 afterburn list'));
  } else if (!fresh) {
    session = await choose(cwd, { next });
    if (next && !session) return console.log(t('Nothing is waiting.', '沒有卡住的對話。'));
  }
  try {
    process.exitCode = await chat({
      session,
      key: getKey(), cwd: session?.limited ? session.cwd : cwd, resume: session?.id, limited: session?.limited, title: session?.title,
      firstPrompt: words || null, model: o.model ?? loadConfig().model, effort: o.effort ?? loadConfig().effort, mode: o.mode, all: o.all,
    });
  } catch (e) { if (session) release(session); throw e; }
}

main().then(() => process.exit(process.exitCode ?? 0), (e) => { console.error(c.red(e.message)); process.exit(1); });
