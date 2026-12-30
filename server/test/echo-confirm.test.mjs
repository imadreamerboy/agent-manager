// The first prompt AM types into an OpenCode pane must be submitted when the
// composer has taken it, however the composer shows it.
//
// OpenCode can paint its first screen before its input handler is installed,
// so until one prompt has been seen in the composer AM does not press Enter
// on a screen that has not painted the prompt back (runner.js typeAndSubmit).
// That check compared the last 48 characters of the prompt with the screen,
// which OpenCode 1.19.6 never satisfies in two ordinary cases:
//   - a paste of three lines or more, or over 150 characters, is shown as
//     `[Pasted ~N lines]`, and every board message AM delivers is such a paste;
//   - a line wrapped in a narrow pane has the composer's `┃` bar in the middle
//     of it.
// Either way the send answered 409 input-not-ready after 20 s with the prompt
// left typed in the composer, and a board mention never woke the agent.
//
// The reader is checked on screens; the whole path is driven through a real
// server and a fake TUI (fixtures/fake-echo-tui.mjs).
//
// Run with:  node test/echo-confirm.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { promptEchoed } from '../src/runner.js';
import { CLIS } from '../src/config.js';
import { freePort } from './free-port.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (what, fn) => {
  try { fn(); console.log(`  ok  ${what}`); } catch (e) {
    failed++; console.log(`  FAIL ${what}\n       ${e.message.split('\n')[0]}`);
  }
};

// ---- reading the echo off a screen ----
const ECHO = CLIS.find((c) => c.id === 'opencode').confirmEcho;
const composer = (...rows) => ['', ...rows.map((r) => `  ┃  ${r}`), '  ┃', '  ┃  Build · Kimi K3 Hugging Face · max', '  ╹▀▀▀▀▀▀▀▀▀▀▀▀'].join('\n');
const EMPTY = composer('Ask anything… "Fix broken tests"');
const MENTION = '[Board message 272 in #general from operator]\n\n@reviewer please confirm you can read this.\n\n'
  + 'Reply in the same thread.\nKeep it to one line.\nThanks!';
const LINE = 'Reply in the general channel with the single word ready now.';
const echoed = (screen, text, before = EMPTY) => promptEchoed(before, screen, text, { pasted: text.includes('\n'), pasteLabel: ECHO.pasteLabel });
console.log('\n# the echo, read off the screen');
check('opencode labels a paste of three lines or more, or over 150 characters, and nothing shorter', () => {
  assert.equal(ECHO.pasteLabel(MENTION), '[Pasted ~7 lines]');
  assert.equal(ECHO.pasteLabel(`\n${MENTION}\n\n`), '[Pasted ~7 lines]', 'the paste is trimmed before its lines are counted');
  assert.equal(ECHO.pasteLabel('x'.repeat(151)), '[Pasted ~1 lines]');
  assert.equal(ECHO.pasteLabel('one\ntwo'), null);
});
check('a pasted prompt shown as its label is an echo', () => {
  assert.equal(echoed(composer('[Pasted ~7 lines]'), MENTION), true);
});
check('a line wrapped over two composer rows, the bar between them, is an echo', () => {
  assert.equal(echoed(composer('Reply in the general channel with the single', 'word ready now.'), LINE), true);
});
check('a short prompt on one row still is', () => {
  assert.equal(echoed(composer('Say ready.'), 'Say ready.'), true);
  assert.equal(echoed(composer('one', 'two'), 'one\ntwo'), true, 'a two-line paste is shown as its text');
});
check('a screen that did not change, or changed without the prompt, is not', () => {
  assert.equal(echoed(EMPTY, LINE), false);
  assert.equal(echoed(composer('Reply in the general'), LINE), false, 'half the line is not the line');
  assert.equal(echoed(`${EMPTY}\n  tab agents`, MENTION), false);
});
check('the label of another paste is not this one', () => {
  assert.equal(echoed(composer('[Pasted ~3 lines]'), MENTION), false);
  const stale = composer('[Pasted ~7 lines]');
  assert.equal(echoed(`${stale}\n  ctrl+p commands`, MENTION, stale), false, 'a label that was already there');
  assert.equal(echoed(composer('[Pasted ~7 lines] [Pasted ~7 lines]'), MENTION, stale), true, 'a second one beside it');
});
check('a label counts only for a prompt that went in as a paste', () => {
  assert.equal(promptEchoed(EMPTY, composer('[Pasted ~1 lines]'), 'x'.repeat(151), { pasted: false, pasteLabel: ECHO.pasteLabel }), false);
});

// ---- and the whole path, through a real server and a fake TUI ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-confirm-'));
const DATA_DIR = path.join(root, 'data'); fs.mkdirSync(DATA_DIR, { recursive: true });
const PUBLIC_DIR = path.join(root, 'public'); fs.mkdirSync(PUBLIC_DIR);
fs.writeFileSync(path.join(PUBLIC_DIR, 'index.html'), '<html>fixture</html>');
const FAKE_DIR = path.join(root, 'fake'); fs.mkdirSync(FAKE_DIR);
const read = (f) => { try { return fs.readFileSync(path.join(FAKE_DIR, f), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const setMode = (m) => {
  fs.writeFileSync(path.join(FAKE_DIR, 'mode'), JSON.stringify(m));
  for (const f of ['enters', 'submitted']) fs.rmSync(path.join(FAKE_DIR, f), { force: true });
};
const PORT = String(await freePort());
const API = `http://127.0.0.1:${PORT}`;
// An allowlist, not process.env: inside a Space the shell exports live agent
// state paths that a child must never inherit.
const inherited = Object.fromEntries(['PATH', 'LANG', 'TZ'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
const home = path.join(root, 'home'); fs.mkdirSync(home);
const backend = spawn('node', ['src/index.js'], {
  cwd: path.join(HERE, '..'), stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...inherited, HOME: home, PORT, DATA_DIR, PUBLIC_DIR, AM_BASHRC: '/nonexistent', SPACE_HOST: '',
    AM_ALLOW_MISSING_ORIGIN: '1', AM_INPUT_ECHO_TIMEOUT_MS: '5000', AM_INPUT_READY_TIMEOUT_MS: '3000', AM_INPUT_READY_QUIET_MS: '1000',
    // One command: the pane runs `exec <run>`, and the login shell may drop
    // a fixture's PATH, so the interpreter is named absolutely.
    AM_TEST_ECHO_CMD: `env FAKE_DIR=${FAKE_DIR} ${process.execPath} ${path.join(HERE, 'fixtures', 'fake-echo-tui.mjs')}` },
});
let logs = '';
backend.stdout.on('data', (d) => { logs += d; });
backend.stderr.on('data', (d) => { logs += d; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch {} await sleep(150); }
  return false;
};
const post = (p, body) => fetch(API + p, { method: 'POST',
  headers: { 'content-type': 'application/json', 'x-am-request': '1' },
  body: body === undefined ? undefined : JSON.stringify(body) });
const openPane = async (name, cols = 100) => {
  const made = await (await post('/api/sessions', { cli: 'test-echo', name, path: '.' })).json();
  const ws = new WebSocket(`${API.replace('http', 'ws')}/ws?session=${made.id}&cols=${cols}&rows=30`, { headers: { 'x-am-request': '1' } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  await sleep(2500);
  return { id: made.id, ws };
};

try {
  if (!await until(() => fetch(`${API}/api/health`).then((r) => r.ok), 60_000)) throw new Error(`server did not start:\n${logs.slice(-1200)}`);
  await post('/api/welcome/seen');
  let pane;
  // Each case on a pane of its own: the check only guards the first prompt of
  // a launch, and a case that fails leaves its prompt in the composer.
  const first = async (name, text, { cols, mode = {} } = {}) => {
    pane?.ws.close();
    pane = await openPane(name, cols);
    setMode(mode);
    const started = Date.now();
    const r = await post(`/api/sessions/${pane.id}/input`, { text });
    return { status: r.status, body: await r.json().catch(() => ({})), ms: Date.now() - started };
  };
  const submitted = () => read('submitted').map((line) => JSON.parse(line));

  console.log('\n# a board message: seven lines, shown as [Pasted ~7 lines]');
  const mention = await first('fake-opencode-mention', MENTION);
  check('is submitted, with one Enter, as the whole message', () => {
    assert.equal(mention.status, 200, JSON.stringify(mention.body));
    assert.deepEqual(submitted(), [MENTION]);
    assert.deepEqual(read('enters'), ['with-text']);
    assert.ok(mention.ms < 4000, `took ${mention.ms} ms`);
  });
  const second = await post(`/api/sessions/${pane.id}/input`, { text: MENTION.replace('272', '273') });
  check('and so is the next one, sent to the same launch', () => {
    assert.equal(second.status, 200);
    assert.equal(submitted().length, 2);
  });

  console.log('\n# one long line in a pane it does not fit');
  const wrapped = await first('fake-opencode-wrapped', LINE, { cols: 50 });
  check('is submitted, with one Enter', () => {
    assert.equal(wrapped.status, 200, JSON.stringify(wrapped.body));
    assert.deepEqual(submitted(), [LINE]);
    assert.deepEqual(read('enters'), ['with-text']);
  });

  console.log('\n# a TUI that drops its first two seconds of input');
  const deaf = await first('fake-opencode-deaf', MENTION, { mode: { deafMs: 2000 } });
  check('gets the message once it listens: typed again, submitted once', () => {
    assert.equal(deaf.status, 200, JSON.stringify(deaf.body));
    assert.deepEqual(submitted(), [MENTION]);
    assert.deepEqual(read('enters'), ['with-text']);
  });

  console.log('\n# a TUI that never takes the input');
  const mute = await first('fake-opencode-mute', MENTION, { mode: { mute: true } });
  check('the send fails input-not-ready, and no Enter is pressed', () => {
    assert.equal(mute.status, 409, `answered ${mute.status}: ${JSON.stringify(mute.body)}`);
    assert.equal(mute.body.code, 'input-not-ready');
    assert.deepEqual(read('enters'), []);
  });
  pane.ws.close();
} catch (error) {
  failed++; console.log(`  FAIL no unexpected exception\n       ${error.stack}`);
} finally {
  backend.kill('SIGTERM');
  await new Promise((r) => { backend.once('exit', r); setTimeout(r, 2000); });
  fs.rmSync(root, { recursive: true, force: true });
}
if (failed) { console.log(`\n${failed} check(s) failed\n${logs.slice(-1500)}`); process.exit(1); }
console.log('\necho-confirm: all checks passed');
