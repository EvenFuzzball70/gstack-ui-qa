/** Pi extension for the shared gstack-ui-qa CLI. No host-specific core changes. */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { StringEnum } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const verbs = ['start', 'step', 'probe', 'finding', 'finish', 'label', 'stats'] as const;
const arms = ['dom_only', 'vision_only', 'hybrid'] as const;
// Interaction commands only. Direct snapshot, image, script, and arbitrary browse
// commands would bypass the driver's evidence-arm capture decisions.
const actions = ['noop', 'goto', 'click', 'fill', 'type', 'press', 'select', 'hover', 'scroll', 'wait', 'viewport', 'device', 'back', 'forward', 'reload'] as const;
const captures = ['auto', 'none', 'screenshot', 'both'] as const;

type Verb = typeof verbs[number];
type Arm = typeof arms[number];
type Options = Record<string, unknown>;

function driverPath(): string {
  const relativeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const root = process.env.GSTACK_UI_QA_ROOT;
  const candidates = root ? [resolve(root, 'scripts', 'qa-driver.mjs')] : [
    join(relativeRoot, 'scripts', 'qa-driver.mjs'),
    join(homedir(), 'src', 'gstack-ui-qa', 'scripts', 'qa-driver.mjs'),
  ];
  const driver = candidates.find(existsSync);
  if (!driver) throw new Error('Cannot find scripts/qa-driver.mjs; set GSTACK_UI_QA_ROOT to the repository root.');
  return driver;
}

function runId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value)) {
    throw new Error('Provide a valid run ID from the QA_RUN_ID line.');
  }
  return value;
}

function localUrl(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Provide a local URL.');
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    throw new Error('QA targets must be local HTTP(S) URLs without credentials.');
  }
  return value;
}

function getArm(driver: string, run: string, cwd: string): Arm {
  const dir = process.env.QA_DATA_DIR ? resolve(cwd, process.env.QA_DATA_DIR) : resolve(dirname(driver), '../data');
  const state = JSON.parse(readFileSync(join(dir, 'runs', run, 'state.json'), 'utf8'));
  if (!arms.includes(state.arm)) throw new Error('Unknown evidence arm in run state.');
  return state.arm;
}

// Do not let text values be interpreted as additional flags by the CLI parser.
function addFlag(args: string[], flag: string, value: unknown): void {
  if (value === undefined || value === false) return;
  if (value === true) { args.push(`--${flag}`); return; }
  const text = String(value);
  if (!text || text.startsWith('--')) throw new Error(`Invalid value for --${flag}.`);
  args.push(`--${flag}`, text);
}

export function buildDriverArgs(verb: Verb, options: Options, cwd: string): string[] {
  if (!verbs.includes(verb)) throw new Error('Unknown QA command.');
  const args = [verb];
  const add = (flag: string, value: unknown) => addFlag(args, flag, value);
  if (verb === 'start') {
    add('url', localUrl(options.url));
    const arm = options.arm ?? 'hybrid';
    if (!arms.includes(arm as Arm)) throw new Error('Unknown evidence arm.');
    add('arm', arm);
    add('resolution', options.resolution);
    add('viewport', options.viewport);
    add('locale', options.locale);
    add('project-dir', cwd);
    add('annotate', options.annotate);
    add('full-page', options.full_page);
  } else if (verb === 'stats') {
    add('days', options.days);
    add('json', true);
  } else {
    add('run', runId(options.run));
    if (verb === 'step') {
      if (!actions.includes(options.action as typeof actions[number])) throw new Error('Use an interaction action; evidence capture is controlled by the run arm.');
      const actionArgs = options.args ?? [];
      if (!Array.isArray(actionArgs) || !actionArgs.every(arg => typeof arg === 'string')) throw new Error('Step args must be strings.');
      if (options.action === 'goto') localUrl(actionArgs[0]);
      add('action', options.action);
      add('args-json', JSON.stringify(actionArgs));
      add('capture', options.capture);
      add('annotate', options.annotate);
      add('full-page', options.full_page);
    } else if (verb === 'finding') {
      for (const field of ['source', 'category', 'severity', 'title', 'detail', 'selector'] as const) add(field, options[field]);
    } else if (verb === 'finish') {
      add('status', options.status);
      add('summary', options.summary);
    } else if (verb === 'label') {
      for (const field of ['finding', 'verdict', 'category', 'title', 'note'] as const) add(field, options[field]);
    }
  }
  return args;
}

export function formatDriverOutput(verb: Verb, stdout: string, arm?: Arm): string {
  // Preserve the anchor verbatim ahead of JSON. Never return the AGY-specific
  // image hint; Pi's built-in read tool accepts an image path directly.
  const anchor = verb === 'start' ? stdout.match(/^QA_RUN_ID=[A-Za-z0-9_-]+\r?\n/)?.[0] ?? '' : '';
  if (verb === 'start' && !anchor) throw new Error('Missing QA_RUN_ID anchor from driver.');
  let result: Record<string, unknown>;
  try {
    result = JSON.parse(stdout.slice(anchor.length));
  } catch {
    if (verb === 'stats' && stdout.trim() === 'No telemetry recorded yet.') return stdout;
    throw new Error('The QA driver returned unexpected output; evidence was not exposed.');
  }
  if (arm && result.arm && result.arm !== arm) throw new Error('Driver output arm does not match the requested run.');
  if (arm === 'dom_only') {
    delete result.screenshot_path;
    delete result.screenshot_paths;
  } else if (arm === 'vision_only') {
    delete result.snapshot;
    delete result.axtree_stats;
    delete result.action_output;
  }
  delete result.read_file_hint;
  if (arm !== 'dom_only' && (result.screenshot_path || result.screenshot_paths)) {
    result.pi_image_hint = 'Use Pi’s read tool on these returned screenshot paths only. Keep the selected evidence arm; Pi controls image encoding.';
  }
  return anchor + JSON.stringify(result, null, 2);
}

const run = Type.String({ description: 'Run ID from QA_RUN_ID.' });
const str = () => Type.Optional(Type.String());
const flag = () => Type.Optional(Type.Boolean());
const category = () => StringEnum(['func', 'i18n_hard', 'i18n_soft', 'layout_hard', 'aesthetic'] as const);
const annotate = () => Type.Optional(StringEnum(['viewport'] as const));

export default function gstackUiQa(pi: ExtensionAPI): void {
  // Core uses a persistent browser daemon and on-disk run state. Expose only
  // sequential tool invocations so two steps cannot race or cross-contaminate runs.
  let queue: Promise<unknown> = Promise.resolve();
  let activeRun: string | undefined;
  function execute(verb: Verb, options: Options, cwd: string, signal?: AbortSignal) {
    const job = queue.then(async () => {
      if (signal?.aborted) throw new Error('QA command cancelled.');
      if (verb === 'start' && activeRun) throw new Error(`Finish ${activeRun} before starting another run.`);
      if (activeRun && ['step', 'probe', 'finding', 'finish'].includes(verb) && options.run !== activeRun) throw new Error(`Complete the active run ${activeRun} first.`);
      const driver = driverPath();
      const argv = buildDriverArgs(verb, options, cwd);
      const arm = verb === 'start' ? (options.arm ?? 'hybrid') as Arm : verb === 'stats' ? undefined : getArm(driver, runId(options.run), cwd);
      if (verb === 'finding' && arm === 'dom_only' && options.source !== 'dom_probe') throw new Error('Use dom_probe findings in dom_only.');
      const child = await pi.exec(process.execPath, [driver, ...argv], { cwd, signal, timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
      if (signal?.aborted || child.killed) throw new Error('QA command cancelled or timed out.');
      if (child.code !== 0) throw new Error(`QA driver failed (exit ${child.code}): ${child.stderr.trim()}`);
      const output = formatDriverOutput(verb, child.stdout, arm);
      if (verb === 'start') activeRun = output.match(/^QA_RUN_ID=([A-Za-z0-9_-]+)/)?.[1];
      if (verb === 'finish' && options.run === activeRun) activeRun = undefined;
      return { content: [{ type: 'text' as const, text: output }], details: {} };
    });
    queue = job.catch(() => {});
    return job;
  }
  pi.registerTool({
    name: 'gstack_qa_start', label: 'GStack QA Start',
    description: 'Start a local UI QA run. Finish the current run before starting another; choose the evidence arm and do not mix arms.',
    promptSnippet: 'Start a local UI QA audit with an explicit evidence arm.',
    promptGuidelines: ['Use gstack_qa_start only for a user-requested local UI QA audit. Preserve QA_RUN_ID, do not read images in dom_only or inspect AXTree text in vision_only, and finish the run with gstack_qa_finish.'],
    parameters: Type.Object({ url: Type.String(), arm: Type.Optional(StringEnum(arms)), resolution: Type.Optional(StringEnum(['low', 'medium', 'high'] as const)), viewport: str(), locale: str(), annotate: annotate(), full_page: flag() }),
    async execute(_id, params, signal, _update, ctx) { return execute('start', params, ctx.cwd, signal); },
  });
  pi.registerTool({
    name: 'gstack_qa_step', label: 'GStack QA Step',
    description: 'Interact with the current QA view; use the interaction args array, not shell commands. Only the chosen arm exposes its permitted evidence.',
    parameters: Type.Object({ run, action: StringEnum(actions), args: Type.Optional(Type.Array(Type.String())), capture: Type.Optional(StringEnum(captures)), annotate: annotate(), full_page: flag() }),
    async execute(_id, params, signal, _update, ctx) { return execute('step', params, ctx.cwd, signal); },
  });
  pi.registerTool({
    name: 'gstack_qa_probe', label: 'GStack QA Probe', description: 'Run deterministic probes in the current run.',
    parameters: Type.Object({ run }),
    async execute(_id, params, signal, _update, ctx) { return execute('probe', params, ctx.cwd, signal); },
  });
  pi.registerTool({
    name: 'gstack_qa_finding', label: 'GStack QA Finding', description: 'Record a verified defect; keep evidence consistent with the run arm.',
    parameters: Type.Object({ run, source: StringEnum(['dom_probe', 'vlm_visual', 'both'] as const), category: category(), severity: StringEnum(['high', 'medium', 'low'] as const), title: Type.String(), detail: Type.String(), selector: str() }),
    async execute(_id, params, signal, _update, ctx) { return execute('finding', params, ctx.cwd, signal); },
  });
  pi.registerTool({
    name: 'gstack_qa_finish', label: 'GStack QA Finish', description: 'Finish the run and build the offline HTML report. Return only concise findings and the report path.',
    parameters: Type.Object({ run, status: Type.Optional(StringEnum(['completed', 'timeout', 'error'] as const)), summary: str() }),
    async execute(_id, params, signal, _update, ctx) { return execute('finish', params, ctx.cwd, signal); },
  });
  pi.registerTool({
    name: 'gstack_qa_label', label: 'GStack QA Label', description: 'Record a user-reviewed TP/FP/FN verdict; never fabricate labels.',
    parameters: Type.Object({ run, verdict: StringEnum(['tp', 'fp', 'fn'] as const), finding: str(), category: Type.Optional(category()), title: str(), note: str() }),
    async execute(_id, params, signal, _update, ctx) { return execute('label', params, ctx.cwd, signal); },
  });
  pi.registerTool({
    name: 'gstack_qa_stats', label: 'GStack QA Stats', description: 'Summarize existing A/B run telemetry as JSON.',
    parameters: Type.Object({ days: Type.Optional(Type.Integer({ minimum: 1 })) }),
    async execute(_id, params, signal, _update, ctx) { return execute('stats', params, ctx.cwd, signal); },
  });
}
