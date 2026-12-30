// One interactive conversation, paid by the API key.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { markClosed, markOpen, release, waiting } from './handoff.mjs';
import { balance, leftText, record, report, setBalance, spendable, spentToday, reserveText, setReserve } from './money.mjs';
import { Markdown, resultPreview, toolDetail, toolLine } from './render.mjs';
import { stalledReviews } from './review.mjs';
import { Screen } from './screen.mjs';
import { c, clean, loadConfig, t, usd, tilde } from './util.mjs';

const MODES = ['default', 'acceptEdits', 'auto', 'plan'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Nothing from the surroundings may switch the account or the endpoint. */
export function childEnv(key, from = process.env) {
  const env = Object.fromEntries(Object.entries(from).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|AFTERBURN_)/.test(k)));
  if (from.AFTERBURN_BASE_URL) env.ANTHROPIC_BASE_URL = from.AFTERBURN_BASE_URL;
  return { ...env, ANTHROPIC_API_KEY: key, AFTERBURN_ACTIVE: '1' };
}

/** The SDK reports a running total, which includes what a resumed session cost before. */
export class Meter {
  spent = 0;
  #last = 0;
  start(total) { this.#last = total; }
  add(total) {
    if (!Number.isFinite(total)) return 0;
    const delta = total >= this.#last ? total - this.#last : total;
    this.#last = total;
    this.spent += delta;
    return delta;
  }
}

/** Answers "1", "1,3" or free text to a multiple-choice question. */
export function pickAnswer(text, question) {
  const chosen = text.split(/[\s,，、]+/).filter(Boolean);
  if (chosen.length && chosen.every((n) => /^\d+$/.test(n) && question.options[n - 1])) {
    return (question.multiSelect ? chosen : chosen.slice(0, 1)).map((n) => question.options[n - 1].label).join(', ');
  }
  return text;
}

const EDITS = ['Edit', 'Write', 'NotebookEdit'];

export async function chat({ key, cwd, resume, limited, title, firstPrompt, model, effort, mode, all, session }) {
  // The SDK's own cap is fixed at the start, so a higher reserve applies at once and a lower one next time.
  const startReserve = loadConfig().reserveUsd;
  const reserve = () => (all ? 0 : Math.max(startReserve, loadConfig().reserveUsd));
  const meter = new Meter();
  const md = new Markdown();
  const outbox = [];
  let wake = () => {};
  let open = true;          // the message stream to the SDK
  let ready = false;        // checks done, messages may go out
  let probing = Boolean(resume);
  let started = false;      // a real message has been sent
  let busy = false;
  let since = 0;
  let sessionId = null;
  let shown = { model: model ?? '', mode: mode ?? 'default' };
  let partial = '';
  let streamed = false;
  let asking = null;
  let turnAsk = Promise.resolve();
  let leaving = 0;
  let failure = null;
  let capped = false;
  const edits = new Set();

  async function* messages() {
    while (open) {
      while (outbox.length && (ready || outbox[0].probe)) {
        const { text } = outbox.shift();
        yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
      }
      await new Promise((r) => { wake = r; });
    }
  }

  const limit = spendable(balance(), reserve());
  if (limit <= 0) {
    if (session) release(session);
    console.log(`${report(null)}\n${c.red(t('Nothing left to burn above the reserve.', '已經到保留額度，不再燒了。'))} ${c.dim(t('--all uses it this once; afterburn reserve 0 changes it for good.', '加 --all 這次連保留的也用；afterburn reserve 0 可改設定。'))}`);
    return 1;
  }

  const q = query({
    prompt: messages(),
    options: {
      cwd, model, effort,
      env: childEnv(key),
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      tools: { type: 'preset', preset: 'claude_code' },
      ...(mode ? { permissionMode: mode } : {}),
      ...(resume ? { resume, forkSession: true } : {}),
      ...(Number.isFinite(limit) ? { maxBudgetUsd: limit } : {}),
      includePartialMessages: true,
      canUseTool: (...args) => { const next = turnAsk.then(() => permit(...args)); turnAsk = next.catch(() => {}); return next; },
    },
  });

  // Checked before a single token is paid for.
  let account;
  try { account = await q.accountInfo(); } catch (e) { q.close(); throw e; }
  if (account.apiKeySource !== 'ANTHROPIC_API_KEY' || (account.apiProvider ?? 'firstParty') !== 'firstParty') {
    q.close();
    throw new Error(t(`Not using your afterburn key (got ${account.apiKeySource ?? account.tokenSource}); stopped before spending anything.`,
      `用的不是你給 afterburn 的 key（實際是 ${account.apiKeySource ?? account.tokenSource}），還沒花錢就先停下來了。`));
  }

  const screen = new Screen({
    onLine: line,
    onEscape: () => { if (busy && !asking) stop(); },
    onModeKey: () => { if (ready) setMode(MODES[(MODES.indexOf(shown.mode) + 1) % MODES.length]); },
    onInterrupt: () => {
      if (asking) return asking.done('n');
      if (busy) return stop();
      if (leaving) return leave();
      leaving = setTimeout(() => { leaving = 0; }, 2000);
      screen.print(c.dim(t('Ctrl+C again to quit', '再按一次 Ctrl+C 離開')));
    },
    onClose: leave,
  });
  const ticker = setInterval(() => {
    status();
    // Other windows spend from the same balance while this one works.
    if (busy && !capped && spendable(balance(), reserve()) <= 0) {
      capped = true;
      screen.print(c.red(t('The windows together reached the reserve.', '幾個視窗加起來已經到保留額度了。')));
      stop();
    }
  }, 1000);
  markOpen([resume].filter(Boolean));

  screen.print(`${c.bold('afterburn')} ${c.dim(t('· Powered by Claude · billed to your API key', '· Powered by Claude · 花的是你的 API 額度'))}`);
  screen.print(c.dim(clean(tilde(cwd))));
  if (resume) {
    screen.print(`${t('Picking up: ', '接著做：')}${c.bold(title)}`);
    screen.print(c.dim(t(`Enter = carry on${limited ? ' from where the limit hit' : ''} · or type · /new = start fresh · /help`, `直接按 Enter = ${limited ? '從用量用完的地方' : ''}繼續 · 或直接打字 · /new = 開新的 · /help`)));
    outbox.push({ text: '/cost', probe: true });
    wake();
  } else {
    screen.print(c.dim(t('Type what you need · /help', '直接打你要做的事 · /help')));
    begin();
  }
  status();
  guide().catch(() => {});

  /** What else the limit stopped, and how to get it going. Free: only looks at files and GitHub. */
  async function guide() {
    const others = await waiting();
    if (others.length) screen.print(c.yellow(t(`${others.length} more conversation(s) stopped too. Run afterburn in these folders:`, `還有 ${others.length} 個對話也停了，到這些資料夾打 afterburn 就能接回來：`)) + others.slice(0, 5).map((s) => `\n${c.dim(`  ${s.title} · ${clean(tilde(s.cwd))}`)}`).join(''));
    const prs = await stalledReviews();
    if (prs.length) screen.print(c.yellow(t(`Automatic review failed on ${prs.length} PR(s). A simpler review can stand in. In a new tab: afterburn review`, `有 ${prs.length} 個 PR 的自動審查沒跑成，我可以用陽春版補審，開新分頁打：afterburn review`)) + prs.slice(0, 5).map((p) => `\n${c.dim(`  ${p.repo}#${p.number} ${p.title}`)}`).join(''));
  }

  function begin() {
    ready = true;
    if (firstPrompt) { send(firstPrompt); firstPrompt = null; }
    wake();
  }

  function status() {
    const b = balance();
    screen.status([
      `${t('burned', '燒掉')} ${c.bold(usd(meter.spent))}${c.dim(` ${t('today', '今天')} ${usd(spentToday())}`)}`,
      leftText(b),
      busy ? c.cyan(`${t('working', '工作中')} ${Math.round((Date.now() - since) / 1000)}s`) : '',
      c.dim(`${shown.model.replace(/^claude-/, '')} ${shown.mode}`.trim()),
    ]);
  }

  function send(text) {
    const now = balance();
    if (spendable(now, reserve()) <= 0) {
      screen.print(c.red(t(`Stopped: down to the ${usd(reserve())} reserve. To use it, /reserve 0 (or less than now), then reopen.`, `停手：只剩保留的 ${usd(reserve())}。要繼續用，先打 /reserve 0（或比現在低的金額），再離開重開。`)));
      return;
    }
    started = true;
    if (!busy) { busy = true; since = Date.now(); }
    outbox.push({ text });
    wake();
    status();
  }

  function stop() {
    screen.print(c.yellow(t('Stopping…', '中斷中…')));
    q.interrupt().catch(() => {});
  }

  function leave() {
    if (!open) return;
    open = false;
    asking?.done('n');
    wake();
    q.close();
  }

  async function setMode(next) {
    try { await q.setPermissionMode(next); shown.mode = next; status(); } catch (e) { screen.print(c.red(clean(e.message))); }
  }

  async function line(text) {
    if (asking) return asking.done(text);
    if (!text) {
      if (resume && !started) send(t('Continue from where you left off.', '從剛才中斷的地方繼續。'));
      return;
    }
    const [cmd, arg] = text.split(/\s+/, 2);
    switch (cmd) {
      case '/exit': case '/quit': return leave();
      case '/help': return screen.print(t(
        '/new  start fresh\n/cost  burned and left\n/balance 82.50  correct what is left\n/reserve 20  stop with this much left\n/model NAME   /effort low…max   /mode default|acceptEdits|auto|plan (Shift+Tab)\n/exit\nEsc stops the work. Your own skills and /commands work here too.',
        '/new  開新對話\n/cost  燒多少、剩多少\n/balance 82.50  校正剩餘金額\n/reserve 20  剩多少就停手\n/model 名稱   /effort low…max   /mode default|acceptEdits|auto|plan（Shift+Tab 切換）\n/exit  離開\nEsc 中斷工作。你平常的 skill 和 /指令也能用。'));
      case '/cost': return screen.print(report(meter.spent));
      case '/balance': {
        const n = Number(arg?.replace('$', ''));
        if (!arg || !(n >= 0)) return screen.print('/balance 82.50');
        setBalance(n, balance()?.granted);
        return status();
      }
      case '/reserve': {
        if (arg && !setReserve(arg)) return screen.print('/reserve 20');
        const saved = loadConfig().reserveUsd;
        const later = arg && (all || saved < startReserve);
        return screen.print(reserveText(saved) + (later ? c.yellow(t(' Applies when you reopen afterburn.', '下次打開 afterburn 才生效。')) : ''));
      }
      case '/new': resume = null; return send('/clear');
      case '/model':
        if (!arg) return screen.print('/model opus|sonnet|haiku|ID');
        try { await q.setModel(arg); shown.model = arg; status(); } catch (e) { screen.print(c.red(clean(e.message))); }
        return;
      case '/effort':
        if (!EFFORTS.includes(arg)) return screen.print(`/effort ${EFFORTS.join('|')}`);
        try { await q.applyFlagSettings({ effortLevel: arg }); screen.print(c.dim(`effort: ${arg}`)); } catch (e) { screen.print(c.red(clean(e.message))); }
        return;
      case '/mode': return MODES.includes(arg) ? setMode(arg) : screen.print(`/mode ${MODES.join('|')}`);
      default: return send(text);
    }
  }

  function ask(label, signal) {
    return new Promise((resolve) => {
      const done = (answer) => {
        if (!asking) return;
        asking = null;
        signal?.removeEventListener('abort', cancel);
        screen.label('› ');
        resolve(answer);
      };
      const cancel = () => done(null);
      asking = { done };
      if (signal?.aborted || !open) return cancel();
      signal?.addEventListener('abort', cancel);
      screen.bell();
      screen.label(label);
    });
  }

  async function permit(name, input, { signal, suggestions }) {
    flush();
    if (name === 'AskUserQuestion') {
      const answers = {};
      for (const question of input.questions ?? []) {
        screen.print(`${c.bold('? ')}${clean(question.question)}\n${question.options.map((o, i) => `  ${i + 1}. ${clean(o.label)} ${c.dim(clean(o.description))}`).join('\n')}`);
        const answer = await ask(t('number or text › ', '編號或直接打字 › '), signal);
        if (!answer) return { behavior: 'deny', message: 'The user did not answer.' };
        answers[question.question] = pickAnswer(answer, question);
      }
      return { behavior: 'allow', updatedInput: { ...input, answers } };
    }
    screen.print(`${c.yellow(t('Allow?', '要執行嗎？'))} ${c.bold(clean(name))}\n${toolDetail(name, input)}`);
    const always = suggestions?.length ? t(' · a always', ' · a 之後都可以') : '';
    const answer = await ask(t(`y yes${always} · n no, or say why › `, `y 可以${always} · n 不要，或直接說原因 › `), signal);
    if (/^(y|yes|可以|好)$/i.test(answer ?? '')) return { behavior: 'allow', updatedInput: input };
    if (always && /^a$/i.test(answer ?? '')) return { behavior: 'allow', updatedInput: input, updatedPermissions: suggestions };
    return { behavior: 'deny', message: !answer || /^(n|no|不要)$/i.test(answer) ? 'The user said no.' : `The user said no: ${answer}` };
  }

  function flush() {
    if (partial) screen.print(md.line(partial));
    partial = '';
  }

  function show(m) {
    if (m.type === 'system' && m.subtype === 'init') {
      sessionId = m.session_id;
      markOpen([resume, sessionId].filter(Boolean));
      shown = { model: m.model, mode: m.permissionMode };
      if (m.apiKeySource !== 'ANTHROPIC_API_KEY') { failure = new Error(`API key source changed to ${m.apiKeySource}`); leave(); }
      return;
    }
    if (m.type === 'conversation_reset') { meter.start(0); return; }
    if (m.type === 'result') {
      if (probing) { probing = false; meter.start(m.total_cost_usd); begin(); return; }
      flush();
      const cost = meter.add(m.total_cost_usd);
      record(m.session_id, cost);
      sessionId = m.session_id;
      if (m.subtype === 'error_max_budget_usd') screen.print(c.red(t('Stopped at the spending cap.', '到花費上限，停手。')));
      else if (m.is_error) screen.print(c.red(clean(m.result || m.errors?.join('\n') || m.subtype)));
      busy = outbox.length > 0;
      screen.print(c.dim(`— ${usd(cost)} · ${Math.round(m.duration_ms / 1000)}s`));
      md.code = false;
      return;
    }
    if (probing) return;
    if (m.type === 'system' && m.subtype === 'api_retry') { screen.print(c.dim(t('The API is busy, retrying…', 'API 忙碌，重試中…'))); return; }
    const nested = Boolean(m.parent_tool_use_id);
    if (m.type === 'stream_event') {
      if (!busy) { busy = true; since = Date.now(); }
      if (nested) return;
      if (m.event.type === 'message_start') streamed = false;
      if (m.event.type === 'content_block_stop') flush();
      if (m.event.type === 'content_block_delta' && m.event.delta.type === 'text_delta') {
        streamed = true;
        const lines = (partial + m.event.delta.text).split('\n');
        partial = lines.pop();
        if (lines.length) screen.print(lines.map((l) => md.line(l)).join('\n'));
      }
      return;
    }
    if (m.type === 'assistant') {
      for (const b of m.message.content) {
        if (b.type === 'tool_use') { flush(); screen.print(`${nested ? '    ' : ''}${c.cyan('●')} ${toolLine(b.name, b.input, { cwd })}`); if (EDITS.includes(b.name)) edits.add(b.id); }
        // Errors arrive whole, without having been streamed; the result repeats them.
        else if (b.type === 'text' && !nested && !streamed && !m.error) screen.print(b.text.split('\n').map((l) => md.line(l)).join('\n'));
      }
      return;
    }
    if (m.type === 'user' && !nested && Array.isArray(m.message.content)) {
      for (const b of m.message.content) {
        if (b.type !== 'tool_result') continue;
        if (edits.delete(b.tool_use_id) && !b.is_error) continue; // "updated successfully" says nothing new
        const text = resultPreview(b.content, b.is_error ? 8 : 3);
        if (text) screen.print((b.is_error ? c.red : c.dim)(text));
      }
    }
  }

  try {
    for await (const m of q) { show(m); status(); }
  } catch (e) {
    // Hitting the cap also ends the process with an error, already shown above.
    if (open && !/maximum budget/i.test(e.message)) failure = e;
  } finally {
    open = false;
    clearInterval(ticker);
    clearTimeout(leaving);
    screen.close();
    markClosed();
    if (session && !started) release(session);
  }
  if (failure) console.error(c.red(clean(failure.message)));
  console.log(report(meter.spent));
  if (sessionId && started) console.log(c.dim(`${t('Back on your plan later', '用量恢復後接回去')}: claude --resume ${sessionId}`));
  return failure ? 1 : 0;
}
