// Knowing which conversation to pick up: a hook notes where the plan limit was hit.
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listSessions } from '@anthropic-ai/claude-agent-sdk';
import { clean, cut, file, readJson, t, writeJson } from './util.mjs';

const DAY = 86400_000;
const HOOK_COMMAND = 'command -v afterburn >/dev/null && afterburn hook || true';
export const settingsPath = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');

export function noteLimit(input, now = Date.now()) {
  if (process.env.AFTERBURN_ACTIVE || input?.hook_event_name !== 'StopFailure' || input.error !== 'rate_limit') return false;
  if (!input.session_id || !input.cwd) return false;
  const seen = readJson(file('limits.json'), {});
  const notes = Object.fromEntries(Object.entries(seen).filter(([, n]) => now - n.at < DAY));
  const quiet = Object.values(notes).some((n) => now - n.at < 3600_000);
  notes[input.cwd] = { sessionId: input.session_id, at: now };
  writeJson(file('limits.json'), notes);
  return !quiet;
}

export function notify(cwd) {
  const script = 'on run a\ndisplay notification (item 1 of a) with title "afterburn"\nend run';
  const text = t(`Plan limit reached. Run "afterburn" in ${cwd} to carry on with your API credits.`, `用量用完了。在 ${cwd} 執行 afterburn，用送的 API 額度接著做。`);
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

/**
 * With nothing asked of the user: the conversation that hit the limit in this
 * folder, else this week's latest one here, else the last one that hit the limit anywhere.
 */
export async function choose(cwd, now = Date.now()) {
  const notes = Object.entries(readJson(file('limits.json'), {})).filter(([, n]) => now - n.at < DAY).sort((a, b) => b[1].at - a[1].at);
  const here = await recent(cwd, 20);
  const find = (list, id) => list.find((s) => s.id === id);
  const note = notes.find(([dir]) => dir === cwd);
  if (note) {
    const s = find(here, note[1].sessionId);
    // Anything newer means the work moved on, here or in Claude itself.
    if (s && s === here[0]) return { ...s, cwd, limited: true };
  }
  if (here.length && now - here[0].at < 7 * DAY) return { ...here[0], cwd };
  for (const [dir, n] of notes) {
    if (!existsSync(dir)) continue;
    const s = find(await recent(dir, 20), n.sessionId);
    if (s) return { ...s, cwd: dir, limited: true };
  }
  return null;
}
