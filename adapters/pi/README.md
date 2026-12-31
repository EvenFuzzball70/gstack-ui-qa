# GStack UI QA for Pi

This extension registers seven Pi tools that call the same `scripts/qa-driver.mjs` as the direct CLI. It does not modify gstack or install other telemetry hooks. Use current Pi (`@earendil-works/pi-coding-agent` 1.12+) and the normal [gstack prerequisites](../../README.md#prerequisites).

From a trusted clone, try the extension:

```sh
pi -e /absolute/path/to/gstack-ui-qa/adapters/pi/gstack-ui-qa.ts
```

For regular use, add the absolute extension path to Pi's `extensions` setting. Alternatively copy the single TS file to `~/.pi/agent/extensions/gstack-ui-qa.ts` and set `GSTACK_UI_QA_ROOT` to the checkout root before starting Pi; `~/src/gstack-ui-qa` is the fallback. `/reload` reloads auto-discovered extensions. Keep the repository checkout available. Pi supplies the `typebox` and Pi API imports.

## Workflow

Ask Pi to audit a local app and specify an arm (`dom_only`, `vision_only`, or `hybrid`) and a resolution. Use one run at a time with the shared browse daemon:

1. `gstack_qa_start` with a localhost/127.0.0.1 URL, arm and optional resolution/viewport/locale. Keep its verbatim `QA_RUN_ID=` line and use that ID for subsequent operations.
2. `gstack_qa_step` with the action (for example `click`, `fill`, `press`, `goto` or `noop`) and an array of action arguments. Capture can be `auto`, `none`, `screenshot` or `both`, as allowed by the arm. For settled viewport labels in an image-enabled run, use `annotate: "viewport"`. No raw snapshot, screenshot or browser-eval actions are exposed.
3. `gstack_qa_probe` returns the deterministic probe results. Record only verified findings using `gstack_qa_finding`, with source, category, severity, title, detail and optional selector.
4. `gstack_qa_finish` generates the offline HTML report. Give the parent a concise text summary and report path, not image bytes.
5. Use `gstack_qa_label` only for user-reviewed verdicts and `gstack_qa_stats` for aggregate telemetry.

### Evidence separation

- **DOM only:** do not read screenshots; use the compact interactive AXTree and deterministic probes.
- **Vision only:** do not read snapshot text or inspect the AXTree through other tools. Use Pi's `read` tool on the screenshots returned by the adapter; use visible labels or selectors for interaction.
- **Hybrid:** use compact AXTree and probes for routine actions and inspect screenshots at settled key views only.

The driver records requested `low`/`medium`/`high` resolution in telemetry; Pi controls its actual image encoding, so this adapter does not claim AGY-identical token counts or image resolution. The Pi adapter does not backfill host token usage. Use the same model, viewport, capture conventions and local commit when comparing runs. Avoid parallel runs on the same browser daemon.

See the shared [visual rubric](../../skills/ui-qa/references/aesthetic-rubric.md) and [i18n checklist](../../skills/ui-qa/references/i18n-checklist.md).

## Verification

```sh
node --check scripts/qa-driver.mjs
node --check scripts/dom-probes.js
node --check scripts/report-builder.mjs
python3 -m py_compile scripts/sync-tokens-hook.py
node --test scripts/*.test.mjs
```

With Pi's packages and TypeScript available to the adapter, the additional offline checks are:

```sh
tsc --noEmit --strict --skipLibCheck --target es2022 --module esnext --moduleResolution bundler adapters/pi/gstack-ui-qa.ts
node --test adapters/pi/gstack-ui-qa.test.mjs
```

The tests call the real driver against an isolated synthetic browse executable (not a browser). For a browser smoke run, set `QA_DATA_DIR` to a temporary directory, start a disposable local test server with no private data, use `pi -e` to load the extension, and exercise the seven tools. Confirm `QA_RUN_ID=` is unchanged, DOM-only returns no screenshot path, vision-only returns no AXTree text, and the report is written. Clean the temporary run data afterward. If Pi or the browse binary is not installed, report that limitation instead of claiming a live test.
