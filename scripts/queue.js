// Step 6: load built workflows into ComfyUI (Playwright-controlled Chromium) and press Run for each. Request records of
// the audio.cpp server (<baseName>.audiocpp.json) are sent there instead; that part always waits until the takes are made.
//
//   npm run queue -- <project> <kind> [--scene sc03] [--all] [--no-wait] [--keep-open] [--front] [--load-only]
//   npm run queue -- _globals persona <persona-slug>
//   npm run queue -- <project> music --backend audiocpp|comfyui   (only what runs there; default both)
//   npm run queue -- --file path/to/workflow.json [...more files]
//
// By default only workflows not queued before are sent (tracked in workflows/<kind>/queued.jsonl).
// Re-queue with --all, or build a new run (npm run build) to regenerate with new seeds.
// Each workflow's ComfyUI tab is closed once it is queued (the job keeps running); --keep-open leaves the tabs.
// --front puts the jobs at the front of ComfyUI's queue (next after the running job) instead of the end.
// --load-only opens each workflow in its own ComfyUI tab for hand-tuning and leaves it there without queuing it;
// it is still recorded in queued.jsonl (prompt_id null) so a later plain `queue` doesn't run it by surprise.
import fs from 'node:fs';
import path from 'node:path';
import { GLOBALS, config, projectDir, personaDir, parseArgs, run } from '../lib/config.js';
import { isAudiocppRecord, isComfyWorkflow, parseName } from '../lib/naming.js';
import { runRecords } from '../lib/audiocpp.js';
import { comfyPage, closeActiveWorkflow } from '../lib/browser.js';

function queuedLog(dir) {
  const f = path.join(dir, 'queued.jsonl');
  const seen = new Set();
  if (fs.existsSync(f)) for (const l of fs.readFileSync(f, 'utf8').split('\n')) if (l.trim()) seen.add(JSON.parse(l).file);
  return { seen, add: (rec) => fs.appendFileSync(f, JSON.stringify(rec) + '\n') };
}

function selectFiles(pos, opts) {
  const extra = pos.filter((p) => p.endsWith('.json'));
  if (opts.file) return [opts.file, ...extra].map((f) => path.resolve(f));
  const [slug, kind, item] = pos;
  if (!slug || !kind) throw new Error('usage: npm run queue -- <project> <kind> [--scene id] [--all] | --file <wf.json>');
  const scope = slug === GLOBALS ? personaDir(item) : projectDir(slug);
  const dir = path.join(scope, 'workflows', kind);
  if (!fs.existsSync(dir)) throw new Error(`No workflows built yet in ${dir}`);
  const want = opts.scene || (slug === GLOBALS ? item : undefined);
  const { seen } = queuedLog(dir);
  return fs.readdirSync(dir)
    .filter((f) => isComfyWorkflow(f) || isAudiocppRecord(f))
    .filter((f) => !want || parseName(f).item === want)
    .filter((f) => opts.all || !seen.has(f))
    .sort()
    .map((f) => path.join(dir, f));
}

async function waitForHistory(promptId) {
  for (;;) {
    const res = await fetch(`${config.comfyUrl}/history/${promptId}`);
    const h = (await res.json())[promptId];
    if (h?.status?.completed || h?.status?.status_str === 'error') return h;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

function outputsOf(h) {
  const out = [];
  for (const node of Object.values(h.outputs || {})) {
    for (const arr of Object.values(node)) {
      if (Array.isArray(arr)) for (const o of arr) if (o?.filename && o.type === 'output') out.push(path.posix.join(o.subfolder || '', o.filename));
    }
  }
  return out;
}

async function queueComfy(files, opts) {
  const { browser, page } = await comfyPage();
  if (opts['load-only']) {
    for (const file of files) {
      const wf = JSON.parse(fs.readFileSync(file, 'utf8'));
      const name = path.basename(file);
      await page.evaluate(({ wf, name }) => window.app.loadGraphData(wf, true, true, name), { wf, name });
      queuedLog(path.dirname(file)).add({ file: name, prompt_id: null, loadedOnly: true, at: new Date().toISOString() });
      console.log(`loaded ${name} into ComfyUI (not queued; tab left open)`);
    }
    await browser.close(); // detach; window and tabs stay open
    return;
  }
  const jobs = [];
  const number = opts.front ? -1 : 0; // ComfyUI frontend: queuePrompt(-1) → POST /prompt { front: true }
  // Each front insert jumps ahead of the previous one, so send them in reverse to keep their order.
  for (const file of opts.front ? [...files].reverse() : files) {
    const wf = JSON.parse(fs.readFileSync(file, 'utf8'));
    const name = path.basename(file);
    await page.evaluate(({ wf, name }) => window.app.loadGraphData(wf, true, true, name), { wf, name });
    const resP = page.waitForResponse((r) => r.url().endsWith('/prompt') && r.request().method() === 'POST', { timeout: 60_000 });
    await page.evaluate((n) => window.app.queuePrompt(n, 1), number);
    const res = await resP;
    const body = await res.json().catch(() => ({}));
    if (!res.ok() || !body.prompt_id) throw new Error(`ComfyUI rejected ${name}: ${JSON.stringify(body.error || body.node_errors ? { error: body.error, node_errors: body.node_errors } : body).slice(0, 1200)}`);
    queuedLog(path.dirname(file)).add({ file: name, prompt_id: body.prompt_id, at: new Date().toISOString() });
    console.log(`queued ${name} → ${body.prompt_id}`);
    if (!opts['keep-open']) await closeActiveWorkflow(page);
    jobs.push({ name, id: body.prompt_id });
  }
  await browser.close(); // detach; window stays open

  if (opts['no-wait']) return;
  console.log(`waiting for ${jobs.length} job(s)…`);
  for (const j of jobs) {
    const h = await waitForHistory(j.id);
    const ok = h.status?.status_str !== 'error';
    const err = (h.status?.messages || []).find(([t]) => t === 'execution_error')?.[1];
    console.log(`${ok ? 'done ' : 'FAIL '} ${j.name}${err ? `  (${err.node_type}: ${err.exception_message})` : ''}`);
    for (const o of outputsOf(h)) console.log(`      ${o}`);
  }
  console.log(`Review at http://localhost:${config.previewPort}`);
}

run(async () => {
  const { pos, opts } = parseArgs();
  if (opts.backend && !['comfyui', 'audiocpp'].includes(opts.backend)) throw new Error('--backend must be comfyui or audiocpp');
  const files = selectFiles(pos, opts).filter((f) => !opts.backend || (opts.backend === 'audiocpp') === isAudiocppRecord(path.basename(f)));
  if (!files.length) { console.log('Nothing new to queue (use --all to re-queue, or build a new run).'); return; }
  const requests = files.filter((f) => isAudiocppRecord(path.basename(f)));
  const workflows = files.filter((f) => !requests.includes(f));
  if (workflows.length) await queueComfy(workflows, opts);
  if (opts['load-only']) {
    if (requests.length) console.log(`${requests.length} audio.cpp request(s) not sent: --load-only is for ComfyUI workflows`);
    return;
  }
  await runRecords(requests, {
    onDone: (file) => queuedLog(path.dirname(file)).add({ file: path.basename(file), prompt_id: null, backend: 'audiocpp', at: new Date().toISOString() }),
  });
});
