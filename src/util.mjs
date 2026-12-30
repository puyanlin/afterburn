import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

export const HOME_DIR = process.env.AFTERBURN_HOME || join(homedir(), '.config', 'afterburn');
export const file = (name) => join(HOME_DIR, name);

export function readJson(path, fallback = null) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, path);
}

export const loadConfig = () => ({ reserveUsd: 10, ...readJson(file('config.json'), {}) });

function detectChinese() {
  const lang = loadConfig().lang || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '';
  if (/^zh/i.test(lang)) return true;
  if (lang && !/^(C|POSIX)\b/.test(lang)) return false;
  if (process.platform !== 'darwin') return false;
  try { return /^zh/i.test(execFileSync('defaults', ['read', '-g', 'AppleLocale'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return false; }
}
let chinese;
/** Picks the message for the user's language: English or Traditional Chinese. */
export const t = (en, zh) => ((chinese ??= detectChinese()) ? zh : en);

export const usd = (n) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
const sgr = (code) => (s) => `\x1b[${code}m${s}\x1b[0m`;
export const c = { dim: sgr(2), bold: sgr(1), red: sgr(31), green: sgr(32), yellow: sgr(33), cyan: sgr(36) };

/** Text from the model, tools or files must not be able to drive the terminal. */
export const clean = (s) => stripVTControlCharacters(String(s ?? '')).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').replace(/\t/g, '  ');

/** A folder as people write it, and without the user name in it. */
export const tilde = (path, home = homedir()) => (typeof path === 'string' && (path === home || path.startsWith(home + '/')) ? `~${path.slice(home.length)}` : path);

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u;
export const width = (s) => [...stripVTControlCharacters(s)].reduce((n, ch) => n + (WIDE.test(ch) ? 2 : 1), 0);
/** Cuts plain text to a number of terminal columns. */
export function cut(s, max) {
  if (width(s) <= max) return s;
  let out = '';
  let n = 0;
  for (const ch of s) {
    n += width(ch);
    if (n > max - 1) break;
    out += ch;
  }
  return out + '…';
}
