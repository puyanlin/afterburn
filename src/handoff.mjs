// Knowing which conversation to pick up: a hook notes where the plan limit was hit.
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, realpathSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getSessionInfo, listSessions } from '@anthropic-ai/claude-agent-sdk';
import { clean, cut, file, readJson, t, writeJson } from './util.mjs';

const DAY = 86400_000;
const HOOK_COMMAND = 'command -v afterburn >/dev/null && afterburn hook || true';
export const settingsPath = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');

const NOTES = () => file('limits');
const OPEN = () => file('open');
const read = (dir) => {
  try { return readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => ({ ...readJson(join(dir, n), {}), path: join(dir, n) })); } catch { return []; }
};
const unlink = (path) => { try { unlinkSync(path); return true; } catch { return false; } };

/** One file per conversation, so sessions that stop at the same moment do not overwrite each other. */
export function noteLimit(input, now = Date.now()) {
  if (process.env.AFTERBURN_ACTIVE || input?.hook_event_name !== 'StopFailure' || input.error !== 'rate_limit') return false;
  if (!/^[\w-]+$/.test(input.session_id ?? '') || !input.cwd) return false;
  const quiet = read(NOTES()).some((n) => now - n.at < 3600_000);
  writeJson(join(NOTES(), `${input.session_id}.json`), { sessionId: input.session_id, cwd: input.cwd, at: now });
  return !quiet;
}

export function notify(cwd) {
  const script = 'on run a\ndisplay notification (item 1 of a) with title "afterburn"\nend run';
  const text = t(`Plan limit reached. Run "afterburn" in ${cwd} to carry on with your API credits, or "afterburn review" to keep PR reviews going.`, `用量用完了。在 ${cwd} 執行 afterburn，用送的 API 額度接著做；PR 審查停擺的話用 afterburn review。`);
  if (process.platform === 'darwin') execFile('osascript', ['-e', script, text], () => {});
}

export function withHook(settings) {
  const groups = settings.hooks?.StopFailure ?? [];
  if (groups.some((g) => g.hooks?.some((h) => h.command === HOOK_COMMAND))) return settings;
  return { ...settings, hooks: { ...settings.hooks, StopFailure: [...groups, { matcher: 'rate_limit', hooks: [{ type: 'command', command: HOOK_COMMAND }] }] } };
}

export function withoutHook(settings) {
  const groups = (settings.hooks?.StopFailure ?? [])
    .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => h.command !== HOOK_COMMAND) })).filter((g) => g.hooks.length);
  const { StopFailure, ...others } = settings.hooks ?? {};
  const hooks = groups.length ? { ...others, StopFailure: groups } : others;
  const { hooks: _, ...rest } = settings;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

/** Adds or removes the hook, keeping a copy of the settings as they were. */
export function editHook(edit) {
  const link = settingsPath();
  const path = existsSync(link) ? realpathSync(link) : link;
  const before = existsSync(path) ? readJson(path) : {};
  if (!before) throw new Error(t(`${path} is not valid JSON; left alone`, `${path} 不是正確的 JSON，沒有動它`));
  const after = edit(before);
  if (JSON.stringify(after) === JSON.stringify(before)) return false;
  if (existsSync(path)) copyFileSync(path, `${path}.before-afterburn`);
  writeJson(path, after);
  return true;
}

const describe = (s) => ({ id: s.sessionId, cwd: s.cwd, title: cut(clean(s.customTitle || s.summary || s.firstPrompt || s.sessionId).replace(/\s+/g, ' '), 60), at: s.lastModified });

export const recent = async (cwd, limit = 10) => (await listSessions({ dir: cwd, limit, includeWorktrees: false })).map(describe);

/** Conversations open in another afterburn window right now. */
function openElsewhere() {
  const ids = new Set();
  for (const w of read(OPEN())) {
    if (w.pid === process.pid) continue;
    try { process.kill(w.pid, 0); w.ids?.forEach((id) => ids.add(id)); } catch (e) {
      if (e.code === 'EPERM') w.ids?.forEach((id) => ids.add(id)); else unlink(w.path);
    }
  }
  return ids;
}

export function markOpen(ids) { writeJson(join(OPEN(), `${process.pid}.json`), { pid: process.pid, ids }); }
export function markClosed() { unlink(join(OPEN(), `${process.pid}.json`)); }

/** Conversations stopped by the plan limit that nobody has picked up, the oldest first. */
export async function waiting(now = Date.now()) {
  const found = [];
  const taken = openElsewhere();
  for (const n of read(NOTES()).sort((a, b) => a.at - b.at)) {
    if (!(now - n.at < DAY)) { unlink(n.path); continue; }
    if (taken.has(n.sessionId) || !existsSync(n.cwd ?? '')) continue;
    const info = await getSessionInfo(n.sessionId, { dir: n.cwd }).catch(() => null);
    if (!info) continue;
    // It went on by itself, so the plan is back and there is nothing to rescue.
    if (info.lastModified > n.at + 120_000) { unlink(n.path); continue; }
    found.push({ ...describe(info), cwd: n.cwd, limited: true, note: n });
  }
  return found;
}

/** Only one window gets a waiting conversation: removing the file is the claim. */
export const claim = (s) => !s.note || unlink(s.note.path);
/** Opened but never used: put it back in the queue. */
export const release = ({ note }) => { if (note) writeJson(note.path, { sessionId: note.sessionId, cwd: note.cwd, at: note.at }); };

/**
 * With nothing asked of the user: a conversation in this folder that the limit
 * stopped, else this week's latest one here, else one stopped in another folder.
 * With next: whichever has waited longest, anywhere.
 */
export async function choose(cwd, { next = false, now = Date.now() } = {}) {
  const queue = await waiting(now);
  const first = (list) => list.find(claim) ?? null;
  if (next) return first(queue);
  const here = first(queue.filter((s) => s.cwd === cwd));
  if (here) return here;
  const taken = openElsewhere();
  const latest = (await recent(cwd, 20)).find((s) => !taken.has(s.id));
  if (latest && now - latest.at < 7 * DAY) return { ...latest, cwd };
  return first(queue.filter((s) => s.cwd !== cwd));
}
