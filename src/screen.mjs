// A scrolling transcript with a status line and an input line kept at the bottom.
import readline from 'node:readline';
import { Transform } from 'node:stream';
import { cut, width } from './util.mjs';

const NEWLINE = '⏎'; // stands in for line breaks inside a paste while it is being edited

/** Keeps a multi-line paste as one message: only a typed Enter submits. */
export class PasteFilter extends Transform {
  inPaste = false;
  held = '';
  _transform(chunk, _enc, done) {
    let s = this.held + chunk.toString('utf8');
    this.held = '';
    let out = '';
    while (s) {
      const mark = this.inPaste ? '\x1b[201~' : '\x1b[200~';
      const at = s.indexOf(mark);
      let part = at < 0 ? s : s.slice(0, at);
      if (at < 0) {
        // The marker may be split over two reads. A lone Esc is a key press, so let that through.
        for (let n = mark.length - 1; n > (this.inPaste ? 0 : 1); n--) {
          if (part.endsWith(mark.slice(0, n))) { this.held = part.slice(-n); part = part.slice(0, -n); break; }
        }
      }
      out += this.inPaste ? part.replace(/\r\n|\r|\n/g, NEWLINE).replace(/\t/g, '  ') : part;
      if (at < 0) break;
      this.inPaste = !this.inPaste;
      s = s.slice(at + mark.length);
    }
    done(null, out);
  }
}

export class Screen {
  #rl; #status = ''; #label = '› '; #closed = false; #input;

  constructor({ onLine, onInterrupt, onEscape, onModeKey, onClose }) {
    const { stdin, stdout } = process;
    this.#input = new PasteFilter();
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.pipe(this.#input);
    stdout.write('\x1b[?2004h');
    this.#rl = readline.createInterface({ input: this.#input, output: stdout, terminal: true, historySize: 200, escapeCodeTimeout: 50 });
    this.#rl.on('line', (line) => { this.#submitted(line); onLine(line.replaceAll(NEWLINE, '\n').trim()); });
    this.#rl.on('SIGINT', () => { if (this.#rl.line) { this.#rl.write(null, { ctrl: true, name: 'e' }); this.#rl.write(null, { ctrl: true, name: 'u' }); } else onInterrupt(); });
    this.#rl.on('close', () => { if (!this.#closed) onClose(); });
    this.#input.on('keypress', (_s, key) => {
      if (key?.name === 'escape') onEscape();
      if (key?.name === 'tab' && key.shift) onModeKey();
    });
    stdout.on('resize', () => this.draw());
  }

  #erase() {
    const { stdout } = process;
    const up = this.#rl.getCursorPos().rows;
    readline.cursorTo(stdout, 0);
    if (up) readline.moveCursor(stdout, 0, -up);
    readline.clearScreenDown(stdout);
    this.#rl.prevRows = 0; // the next draw starts from here
  }

  /** Enter has moved below the input: take the status and input away, keep what was typed. */
  #submitted(line) {
    const { stdout } = process;
    readline.moveCursor(stdout, 0, -(2 + Math.floor(width(this.#label + line) / (stdout.columns || 80))));
    readline.cursorTo(stdout, 0);
    readline.clearScreenDown(stdout);
    if (line) stdout.write(`\x1b[1m› ${line.replaceAll(NEWLINE, '\r\n  ')}\x1b[0m\r\n`);
    this.#rl.prevRows = 0;
    this.#paint();
  }

  #paint() {
    this.#rl.setPrompt(`${this.#status}\n${this.#label}`);
    this.#rl.prompt(true);
  }

  draw() {
    if (this.#closed) return;
    this.#erase();
    this.#paint();
  }

  print(text) {
    if (this.#closed) { process.stdout.write(text + '\n'); return; }
    this.#erase();
    process.stdout.write(text.replace(/\n/g, '\r\n') + '\r\n');
    this.#paint();
  }

  /** parts are dropped from the end when the window is too narrow for all of them. */
  status(parts) {
    const max = (process.stdout.columns || 80) - 1;
    let line = '';
    for (const p of parts.filter(Boolean)) {
      const next = line ? `${line} │ ${p}` : p;
      if (width(next) > max) { if (!line) line = cut(p.replace(/\x1b\[[0-9;]*m/g, ''), max); break; }
      line = next;
    }
    if (line === this.#status) return;
    if (this.#closed) return;
    this.#erase();
    this.#status = line;
    this.#paint();
  }

  label(text) { this.#erase(); this.#label = text; this.#paint(); }

  bell() { process.stdout.write('\x07'); }

  close() {
    if (this.#closed) return;
    this.#erase();
    this.#closed = true;
    this.#rl.close();
    process.stdout.write('\x1b[?2004l');
    process.stdin.unpipe(this.#input);
    process.stdin.setRawMode(false);
    process.stdin.pause();
  }
}
