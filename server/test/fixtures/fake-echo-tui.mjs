#!/usr/bin/env node
// A composer that behaves like the OpenCode TUI where it matters for delivery
// (server/test/echo-confirm.test.mjs), as seen on opencode 1.19.6:
//   - every composer row opens with a `┃` bar, so a prompt wrapped over two
//     rows of a narrow pane has the bar in the middle of its text;
//   - a bracketed paste is trimmed, and one of three lines or more, or over
//     150 characters, is shown as `[Pasted ~N lines]`, never as its text;
//   - Ctrl+U clears the composer; Enter submits what it holds and draws the
//     prompt, in full, into the conversation above a fresh composer.
// Faults, read from $FAKE_DIR/mode as JSON when input first arrives:
//   deafMs — input is dropped for this long after its first byte (a TUI whose
//            screen is painted before its input handler is installed);
//   mute   — input is dropped for good.
// An Enter that arrives while input is dropped is recorded as `while-deaf`.
// Every Enter received is appended to $FAKE_DIR/enters, every submit to
// $FAKE_DIR/submitted.
import fs from 'node:fs';
import path from 'node:path';
const dir = process.env.FAKE_DIR;
const log = (file, line) => fs.appendFileSync(path.join(dir, file), `${line}\n`);
const mode = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'mode'), 'utf8')); } catch { return {}; } };
let shown = '';          // what the composer shows
let pastes = [];         // { label, text } behind each paste label in it
const said = [];         // the conversation so far
let deafUntil = null;
const wrap = (text, width) => {
  const rows = [];
  for (const line of text.split('\n')) {
    const cells = [...line];
    do rows.push(cells.splice(0, width).join('')); while (cells.length);
  }
  return rows;
};
const draw = () => {
  const cols = process.stdout.columns || 80;
  const bar = (text) => wrap(text, Math.max(8, cols - 6)).map((row) => `  ┃  ${row}`.trimEnd());
  const rows = ['  fake opencode', '', ...said.flatMap((text) => [...bar(text), '']),
    '  ┃', ...bar(shown), '  ┃', '  ┃  Build · Fake Model', `  ╹${'▀'.repeat(Math.max(8, cols - 6))}`];
  process.stdout.write(`\x1b[H\x1b[2J${rows.join('\r\n')}`);
};
const expanded = () => pastes.reduce((text, p) => text.replace(p.label, p.text), shown).trim();
process.stdin.setRawMode?.(true);
draw();
let buf = '';
let inPaste = false, pasted = '';
process.stdin.on('data', (chunk) => {
  if (deafUntil === null) {
    const m = mode();
    deafUntil = m.mute ? Infinity : Date.now() + (m.deafMs || 0);
  }
  if (Date.now() < deafUntil) { for (const ch of chunk.toString('utf8')) if (ch === '\r') log('enters', 'while-deaf'); return; }
  buf += chunk.toString('utf8');
  while (buf) {
    if (inPaste) {
      const end = buf.indexOf('\x1b[201~');
      if (end < 0) { pasted += buf; buf = ''; break; }
      pasted += buf.slice(0, end); buf = buf.slice(end + 6); inPaste = false;
      const text = pasted.replace(/\r\n?/g, '\n').trim();
      const lines = text.split('\n').length;
      if (lines >= 3 || text.length > 150) {
        const label = `[Pasted ~${lines} lines]`;
        pastes.push({ label, text }); shown += `${label} `;
      } else shown += text;
      draw();
      continue;
    }
    if (buf.startsWith('\x1b[200~')) { inPaste = true; pasted = ''; buf = buf.slice(6); continue; }
    const ch = buf[0]; buf = buf.slice(1);
    if (ch === '\r') {
      log('enters', shown ? 'with-text' : 'empty');
      if (!shown) continue;
      const text = expanded();
      log('submitted', JSON.stringify(text));
      said.push(text); shown = ''; pastes = [];
      draw();
    } else if (ch === '\x15') { shown = ''; pastes = []; draw(); }
    else if (ch >= ' ') { shown += ch; draw(); }
  }
});
