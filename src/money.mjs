// What was burned (a local ledger) and what is left (a balance reading minus the ledger).
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { HOME_DIR, file, loadConfig, readJson, writeJson, c, t, usd } from './util.mjs';

export const STALE_HOURS = 36;

export function record(session, amount, at = new Date()) {
  if (!(amount > 0)) return;
  mkdirSync(HOME_DIR, { recursive: true });
  appendFileSync(file('ledger.jsonl'), JSON.stringify({ at: at.toISOString(), session, usd: amount }) + '\n');
}

export function spentSince(date) {
  let text = '';
  try { text = readFileSync(file('ledger.jsonl'), 'utf8'); } catch { return 0; }
  let sum = 0;
  for (const line of text.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (new Date(row.at) >= date && row.usd > 0) sum += row.usd;
    } catch { /* a blank or half-written line */ }
  }
  return sum;
}

export function spentToday(now = new Date()) {
  return spentSince(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
}

/** A reading is {read_at, remaining_usd, granted_usd?, expires_at?}. */
function valid(r) {
  return r && Number.isFinite(r.remaining_usd) && !Number.isNaN(Date.parse(r.read_at)) ? r : null;
}

export const setBalance = (remaining, granted, now = new Date()) =>
  writeJson(file('balance.json'), { read_at: now.toISOString(), remaining_usd: remaining, ...(granted ? { granted_usd: granted } : {}) });

/** The newest reading, less what this tool has spent since. null when there is nothing usable. */
export function balance(now = new Date(), config = loadConfig()) {
  const readings = [valid(readJson(file('balance.json'))), config.balanceFile && valid(readJson(config.balanceFile))]
    .filter(Boolean).sort((a, b) => Date.parse(b.read_at) - Date.parse(a.read_at));
  const r = readings[0];
  if (!r) return null;
  const readAt = new Date(r.read_at);
  const expiresAt = r.expires_at ? new Date(r.expires_at) : null;
  if (expiresAt && expiresAt <= now) return { expired: true, readAt, expiresAt };
  return {
    left: r.remaining_usd - spentSince(readAt),
    granted: r.granted_usd || null,
    readAt, expiresAt,
    stale: now - readAt > STALE_HOURS * 3600_000,
  };
}

/** How much may still be spent before the reserve; Infinity when the balance is unknown. */
export function spendable(b, reserve) {
  return b && !b.expired ? b.left - reserve : Infinity;
}

/** Saves how much to leave for other apps. false when it is not an amount. */
export function setReserve(text) {
  const digits = String(text ?? '').trim().replace(/^\$/, '');
  const n = Number(digits);
  if (!digits || !Number.isFinite(n) || n < 0) return false;
  writeJson(file('config.json'), { ...readJson(file('config.json'), {}), reserveUsd: n });
  return true;
}

export const reserveText = (n = loadConfig().reserveUsd) => (n > 0
  ? t(`Stops with ${usd(n)} left.`, `剩 ${usd(n)} 時會停手，留給其他程式。`)
  : t('Keeps no reserve: burns to zero.', '不保留，會用到 0。'));

export function bar(left, granted, cells = 10) {
  const full = Math.max(0, Math.min(cells, Math.round((left / granted) * cells)));
  return '█'.repeat(full) + '░'.repeat(cells - full);
}

export function leftText(b) {
  if (!b) return c.yellow(t('left: unknown (afterburn balance 82.50)', '剩多少：不明（afterburn balance 82.50 可設定）'));
  if (b.expired) return c.yellow(t('left: unknown, last reading is from an expired period', '剩多少：不明，上次讀到的那期已到期'));
  const ratio = b.granted ? b.left / b.granted : 1;
  const paint = ratio < 0.15 || b.left <= 0 ? c.red : ratio < 0.4 ? c.yellow : c.green;
  const text = `${t('left', '剩約')} ${usd(b.left)}${b.granted ? `/${usd(b.granted).replace('.00', '')} ${bar(b.left, b.granted)}` : ''}`;
  return paint(text) + (b.stale ? c.yellow(t(' (old reading)', '（讀數過舊）')) : '');
}

export function report(sessionSpent, now = new Date()) {
  const b = balance(now);
  const when = (d) => d.toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const lines = [];
  if (sessionSpent != null) lines.push(`${t('This run ', '本次燒掉')}  ${usd(sessionSpent)}`);
  lines.push(`${t('Today    ', '今天燒掉')}  ${usd(spentToday(now))}`);
  lines.push(leftText(b));
  if (b && !b.expired) {
    lines.push(c.dim(t(
      `Console balance read ${when(b.readAt)}, minus what afterburn spent since. Other apps on the same organization show up at the next reading.`,
      `Console 餘額讀於 ${when(b.readAt)}，再扣掉 afterburn 之後花的；同組織其他程式的花費，要到下次讀取才會算進來。`)));
    if (b.expiresAt) lines.push(c.dim(`${t('Expires', '到期')} ${when(b.expiresAt)}`));
    lines.push(c.dim(`${reserveText()} ${t('Change it: afterburn reserve 20', '要改：afterburn reserve 20')}`));
  }
  return lines.join('\n');
}
