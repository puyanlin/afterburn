import { c, clean, cut, tilde } from './util.mjs';

/** Light Markdown: enough to read comfortably, one line at a time. */
export class Markdown {
  code = false;
  line(raw) {
    const s = clean(raw);
    if (/^\s*```/.test(s)) { this.code = !this.code; return c.dim(s); }
    if (this.code) return c.cyan(s);
    if (/^#{1,6} /.test(s)) return c.bold(s.replace(/^#+ /, ''));
    return s.replace(/`([^`]+)`/g, (_, x) => c.cyan(x)).replace(/\*\*([^*]+)\*\*/g, (_, x) => c.bold(x));
  }
}

/** What a tool is about to do, in one line. */
export function toolLine(name, input = {}, { cwd = '', max = 160 } = {}) {
  const path = input.file_path ?? input.notebook_path;
  const short = typeof path === 'string' && cwd && path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : tilde(path);
  const main = input.command ?? short ?? input.pattern ?? input.url ?? input.query ?? input.skill ?? input.description ?? JSON.stringify(input);
  return `${c.bold(clean(name))} ${c.dim(cut(clean(main).replace(/\s*\n\s*/g, ' ⏎ '), max))}`;
}

/** The whole of what is being approved: nothing is hidden from the person deciding. */
export function toolDetail(name, input = {}) {
  if (typeof input.command === 'string') return clean(input.command);
  if (typeof input.old_string === 'string') {
    const mark = (s, sign, paint) => clean(s).split('\n').map((l) => paint(`${sign} ${l}`)).join('\n');
    return `${clean(input.file_path)}\n${mark(input.old_string, '-', c.red)}\n${mark(input.new_string, '+', c.green)}`;
  }
  if (typeof input.content === 'string') return `${clean(input.file_path)}\n${clean(input.content)}`;
  if (typeof input.plan === 'string') return clean(input.plan);
  return clean(JSON.stringify(input, null, 2));
}

export function resultPreview(content, lines = 3) {
  const text = clean(typeof content === 'string' ? content : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')).trim();
  if (!text) return '';
  const all = text.split('\n');
  return all.slice(0, lines).map((l) => `  ${cut(l, 140)}`).join('\n') + (all.length > lines ? `\n  … +${all.length - lines}` : '');
}
