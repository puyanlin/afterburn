// The API key lives in the macOS keychain, or in AFTERBURN_API_KEY.
import { execFileSync, spawnSync } from 'node:child_process';

const SERVICE = 'afterburn';
const ACCOUNT = 'anthropic-api-key';

export function keyProblem(key) {
  if (/^sk-ant-(admin|oat)/.test(key)) return 'wrong-kind';
  return /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key) ? null : 'malformed';
}

export function getKey() {
  if (process.env.AFTERBURN_API_KEY) return process.env.AFTERBURN_API_KEY.trim();
  if (process.platform !== 'darwin') return null;
  try {
    return execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}

export function saveKey(key) {
  if (keyProblem(key)) throw new Error('not an API key');
  // Through stdin, so the key never shows up in the process list.
  spawnSync('security', ['-i'], { input: `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w ${key}\n`, stdio: ['pipe', 'ignore', 'ignore'] });
  if (getKey() !== key) throw new Error('the keychain did not keep the key');
}

export function deleteKey() {
  return spawnSync('security', ['delete-generic-password', '-s', SERVICE, '-a', ACCOUNT], { stdio: 'ignore' }).status === 0;
}

/** Lists models, which is free. Returns null when the key works, else a reason. */
export async function checkKey(key, base = process.env.AFTERBURN_BASE_URL || 'https://api.anthropic.com') {
  try {
    const res = await fetch(`${base}/v1/models?limit=1`, { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(15_000) });
    return res.ok ? null : `HTTP ${res.status}`;
  } catch (e) { return e.message; }
}
