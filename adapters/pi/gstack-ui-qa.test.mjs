import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import extension, { buildDriverArgs, formatDriverOutput } from './gstack-ui-qa.ts';

const run = 'qa-fixture';
test('adapter uses separate CLI values and limits raw capture or remote navigation', () => {
  assert.deepEqual(buildDriverArgs('step', { run, action: 'fill', args: ['@e1', '--literal; $HOME'] }, '/project'), [
    'step', '--run', run, '--action', 'fill', '--args-json', '["@e1","--literal; $HOME"]',
  ]);
  assert.throws(() => buildDriverArgs('step', { run, action: 'snapshot' }, '/project'), /interaction/);
  assert.throws(() => buildDriverArgs('step', { run, action: 'screenshot' }, '/project'), /interaction/);
  assert.throws(() => buildDriverArgs('step', { run, action: 'goto', args: ['https://example.org/'] }, '/project'), /local HTTP/);
  assert.throws(() => buildDriverArgs('probe', { run: '../data' }, '/project'), /valid run ID/);
});

test('output preserves the exact anchor and excludes the disallowed evidence', () => {
  const anchor = `QA_RUN_ID=${run}\n`;
  const output = { arm: 'vision_only', snapshot: 'HIDDEN', axtree_stats: {}, action_output: 'HIDDEN', screenshot_path: '/tmp/shot.png', read_file_hint: 'AGY' };
  const result = formatDriverOutput('start', anchor + JSON.stringify(output), 'vision_only');
  assert.ok(result.startsWith(anchor));
  assert.ok(!result.includes('HIDDEN'));
  assert.ok(!result.includes('AGY'));
  assert.match(result, /Pi’s read tool/);
  assert.ok(!formatDriverOutput('step', JSON.stringify({ ...output, arm: 'dom_only' }), 'dom_only').includes('/tmp/shot.png'));
  assert.throws(() => formatDriverOutput('start', '{}', 'dom_only'), /Missing QA_RUN_ID/);
  assert.throws(() => formatDriverOutput('step', JSON.stringify(output), 'dom_only'), /arm does not match/);
});

test('all seven registered tools drive the actual shared CLI with isolated synthetic browse', { skip: process.platform === 'win32' ? 'POSIX executable fixture' : false }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gstack-pi-'));
  const env = { ...process.env, QA_DATA_DIR: root, GSTACK_BROWSE_BIN: path.join(root, 'browse') };
  const runs = [];
  const originalData = process.env.QA_DATA_DIR;
  const originalBrowse = process.env.GSTACK_BROWSE_BIN;
  process.env.QA_DATA_DIR = root;
  process.env.GSTACK_BROWSE_BIN = env.GSTACK_BROWSE_BIN;
  t.after(() => {
    if (originalData === undefined) delete process.env.QA_DATA_DIR; else process.env.QA_DATA_DIR = originalData;
    if (originalBrowse === undefined) delete process.env.GSTACK_BROWSE_BIN; else process.env.GSTACK_BROWSE_BIN = originalBrowse;
    for (const run of runs) fs.rmSync(path.join(os.tmpdir(), 'gstack-ui-qa', run), { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(env.GSTACK_BROWSE_BIN, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(path.join(root, 'calls'))}, JSON.stringify(args) + '\\n');
if (args[0] === 'snapshot') {
  console.log('@e1 [button] "Target"');
  if (args.includes('-a')) {
    const output = args[args.indexOf('-o') + 1];
    fs.writeFileSync(output, 'Synthetic screenshot, not PNG');
    console.log('[annotated screenshot: ' + output + ']');
  }
} else if (args[0] === 'screenshot') {
  fs.writeFileSync(args.at(-1), 'Synthetic screenshot, not PNG');
} else if (args[0] === 'eval') console.log('{}');
`, { mode: 0o700 });
  const tools = new Map();
  extension({
    registerTool: tool => tools.set(tool.name, tool),
    async exec(command, args, options) {
      const output = await promisify(execFile)(command, args, { ...options, env });
      return { ...output, code: 0, killed: false, truncated: false };
    },
  });
  assert.equal(tools.size, 7);
  const call = async (verb, params) => (await tools.get('gstack_qa_' + verb).execute('fixture', params, undefined, undefined, { cwd: root })).content[0].text;
  for (const arm of ['dom_only', 'vision_only', 'hybrid']) {
    const started = await call('start', { url: 'http://127.0.0.1/', arm });
    const id = started.match(/^QA_RUN_ID=(.+)\n/)[1];
    runs.push(id);
    const start = JSON.parse(started.slice(started.indexOf('{')));
    assert.equal(start.arm, arm);
    assert.equal(Boolean(start.snapshot), arm !== 'vision_only');
    assert.equal(Boolean(start.screenshot_path), arm !== 'dom_only');
    await assert.rejects(call('start', { url: 'http://127.0.0.1/', arm }), /Finish/);
    const step = JSON.parse(await call('step', { run: id, action: 'noop', capture: 'both' }));
    assert.equal(Boolean(step.snapshot), arm !== 'vision_only');
    assert.equal(Boolean(step.screenshot_path), arm !== 'dom_only');
    assert.equal(JSON.parse(await call('probe', { run: id })).arm, arm);
    const found = JSON.parse(await call('finding', { run: id, source: 'dom_probe', category: 'func', severity: 'low', title: 'Synthetic finding', detail: 'Fixture' }));
    assert.equal(found.finding_id, 'F01');
    const finished = JSON.parse(await call('finish', { run: id }));
    assert.ok(fs.existsSync(finished.report_path));
    assert.equal(JSON.parse(await call('label', { run: id, finding: 'F01', verdict: 'tp' })).labeled, true);
  }
  const stats = JSON.parse(await call('stats', {}));
  assert.equal(stats.rows.length, 3);
});
