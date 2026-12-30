import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { filterHttpErrorLines, httpStatusFromNetworkLine } from './qa-driver.mjs';

test('font filenames containing 400/500 with a 200 status are not HTTP errors', () => {
  const lines = [
    'GET http://localhost:3000/fonts/puhuiti-400.woff2 -> 200',
    'GET http://localhost:3000/fonts/puhuiti-500.woff2 -> 200',
  ];
  assert.equal(httpStatusFromNetworkLine(lines[0]), 200);
  assert.deepEqual(filterHttpErrorLines(lines), []);
});

test('real 404/500/502 statuses after -> are HTTP errors', () => {
  const lines = [
    'GET http://localhost:3000/missing -> 404',
    'POST http://localhost:3000/api/save -> 500',
    'GET http://localhost:3000/api/proxy -> 502',
    'GET http://localhost:3000/fonts/puhuiti-400.woff2 -> 200',
  ];
  assert.deepEqual(filterHttpErrorLines(lines), lines.slice(0, 3));
});

test('fallback without -> strips URLs, paths and filenames before reading status', () => {
  assert.equal(
    httpStatusFromNetworkLine('GET http://localhost:3000/fonts/puhuiti-400.woff2 200'),
    200,
  );
  assert.deepEqual(
    filterHttpErrorLines([
      'GET http://localhost:3000/fonts/puhuiti-500.woff2 200',
      'GET /api/items 500',
      'puhuiti-400.woff2 200',
    ]),
    ['GET /api/items 500'],
  );
});

test('real gstack browse Unicode arrow (→) format parses status directly', () => {
  const lines = [
    'GET http://127.0.0.1:33427/fonts/puhuiti-400.woff2 → 200 (152ms, 12B)',
    'GET http://127.0.0.1:33427/fonts/puhuiti-500.woff2 → 200 (152ms, 12B)',
    'GET http://127.0.0.1:33427/missing-item → 404 (11ms, 19B)',
    'GET http://127.0.0.1:33427/api/boom → 500 (11ms, 22B)',
  ];
  assert.equal(httpStatusFromNetworkLine(lines[0]), 200);
  assert.equal(httpStatusFromNetworkLine(lines[2]), 404);
  assert.deepEqual(filterHttpErrorLines(lines), lines.slice(2));
});

// Windows does not execute a shebang script directly via execFileSync.
const fixtureOptions = { skip: process.platform === 'win32' ? 'POSIX executable fixture' : false };

// Model the browse daemon's ref table: every snapshot replaces it. Older
// browse versions may produce different -i and -i -c maps, and even with
// identical flags a second capture can observe a different page.
function driverFixture(t, arm) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-driver-test-'));
  const browse = path.join(dir, 'browse');
  const callsFile = path.join(dir, 'calls');
  const driver = fileURLToPath(new URL('./qa-driver.mjs', import.meta.url));
  const run = path.basename(dir);
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.join(os.tmpdir(), 'gstack-ui-qa', run), { recursive: true, force: true });
  });
  fs.writeFileSync(browse, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const dir = path.dirname(__filename);
fs.appendFileSync(path.join(dir, 'calls'), JSON.stringify(args) + '\\n');
const state = path.join(dir, 'refs');
if (args[0] === 'snapshot') {
  const compact = args.includes('-c');
  const text = compact ? '@e1 [button] "Target"' : '@e1 [heading] "Other"\\n@e2 [button] "Target"';
  fs.writeFileSync(state, compact ? '@e1' : '@e2');
  console.log(text);
  if (args.includes('-a')) {
    if (process.env.FAIL_ANNOTATION === '1') process.exit(1);
    const output = args[args.indexOf('-o') + 1];
    // A deterministic contract fixture rather than a real PNG.
    fs.writeFileSync(output, fs.readFileSync(state));
    console.log('\\n[annotated screenshot: ' + output + ']');
    console.log('[annotated: 1 skipped: @e9]');
  }
} else if (args[0] === 'screenshot') {
  fs.writeFileSync(args.at(-1), 'plain screenshot');
} else if (args[0] === 'click') {
  if (args[1] !== fs.readFileSync(state, 'utf8')) process.exit(1);
  console.log('Target clicked');
} else if (args[0] === 'eval') {
  console.log('{}');
}
`, { mode: 0o700 });
  const env = { ...process.env, GSTACK_BROWSE_BIN: browse, QA_DATA_DIR: dir };
  function invoke(...args) {
    const text = execFileSync(process.execPath, [driver, ...args], { env, encoding: 'utf8' });
    return JSON.parse(text.slice(text.indexOf('{')));
  }
  const start = invoke('start', '--url', 'http://127.0.0.1/', '--arm', arm, '--run-id', run);
  function step(...args) { return invoke('step', '--run', run, '--no-probe', ...args); }
  function calls() {
    return fs.readFileSync(callsFile, 'utf8').trim().split('\n').map(JSON.parse);
  }
  return { start, step, calls, env };
}

test('hybrid annotation returns refs from the same compact capture as its image', fixtureOptions, (t) => {
  const { step, calls } = driverFixture(t, 'hybrid');
  const previous = calls().length;
  const frame = step('--action', 'noop', '--capture', 'both', '--annotate', '--measure-raw');
  assert.equal(frame.snapshot, '@e1 [button] "Target"');
  assert.equal(frame.axtree_stats.interactive_nodes, 1);
  assert.equal(frame.screenshot_warning, '[annotated: 1 skipped: @e9]');
  assert.ok(frame.axtree_stats.raw_chars > frame.axtree_stats.pruned_chars);
  assert.equal(fs.readFileSync(frame.screenshot_path, 'utf8'), '@e1');
  const snapshots = calls().slice(previous).filter(args => args[0] === 'snapshot');
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots[0], ['snapshot']);
  assert.deepEqual(snapshots[1].slice(0, -1), ['snapshot', '-i', '-c', '-a', '-o']);
  const click = step('--action', 'click', '--arg', '@e1', '--capture', 'none');
  assert.equal(click.action_ok, true);
  assert.equal(click.action_output, 'Target clicked');
});

test('raw measurement does not clobber refs from a regular compact snapshot', fixtureOptions, (t) => {
  const { start, step } = driverFixture(t, 'hybrid');
  assert.equal(start.snapshot, '@e1 [button] "Target"');
  assert.equal(step('--action', 'click', '--arg', '@e1', '--capture', 'none').action_ok, true);
  const frame = step('--action', 'noop', '--capture', 'auto', '--measure-raw');
  assert.equal(frame.snapshot, '@e1 [button] "Target"');
  assert.equal(step('--action', 'click', '--arg', '@e1', '--capture', 'none').action_ok, true);
});

test('annotate does not expose screenshots to dom_only or snapshot text to vision_only', fixtureOptions, (t) => {
  const dom = driverFixture(t, 'dom_only');
  const domFrame = dom.step('--action', 'noop', '--capture', 'both', '--annotate');
  assert.equal(domFrame.snapshot, '@e1 [button] "Target"');
  assert.equal(domFrame.screenshot_path, undefined);
  assert.ok(dom.calls().every(args => !args.includes('-a') && args[0] !== 'screenshot'));

  const vision = driverFixture(t, 'vision_only');
  const visionFrame = vision.step('--action', 'noop', '--capture', 'both', '--annotate');
  assert.equal(visionFrame.snapshot, undefined);
  assert.equal(visionFrame.axtree_stats, undefined);
  assert.ok(visionFrame.screenshot_annotated);
  assert.equal(vision.start.snapshot, undefined);
  assert.ok(vision.start.screenshot_annotated);
});

test('failed combined annotation restores a plain compact snapshot without exposing a broken image', fixtureOptions, (t) => {
  const { step, env } = driverFixture(t, 'hybrid');
  env.FAIL_ANNOTATION = '1';
  const frame = step('--action', 'noop', '--capture', 'both', '--annotate');
  assert.equal(frame.snapshot, '@e1 [button] "Target"');
  assert.equal(frame.screenshot_path, undefined);
  assert.equal(step('--action', 'click', '--arg', '@e1', '--capture', 'none').action_ok, true);
});
