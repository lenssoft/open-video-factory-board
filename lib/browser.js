// A long-lived Chromium window (Playwright's bundled build) with remote debugging,
// so scripts can attach over CDP while you keep using the same window yourself.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';
import os from 'node:os';
import { config } from './config.js';

// Kept OUTSIDE the project: Chromium writes to its profile constantly, which makes VS Code's file watcher and git panel flicker.
const PROFILE_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'videostudio', 'chrome-profile');

const cdpUrl = `http://127.0.0.1:${config.chromeDebugPort}`;

async function cdpAlive() {
  try { return (await fetch(`${cdpUrl}/json/version`)).ok; } catch { return false; }
}

export async function ensureChrome() {
  if (await cdpAlive()) return;
  const child = spawn(chromium.executablePath(), [
    `--remote-debugging-port=${config.chromeDebugPort}`,
    `--user-data-dir=${PROFILE_DIR}`,
    '--no-first-run', '--no-default-browser-check',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--use-mock-keychain', // no saved passwords here; without it a macOS Keychain prompt blocks every page load
    config.comfyUrl,
  ], { detached: true, stdio: 'ignore' });
  child.unref();
  for (let i = 0; i < 40; i++) {
    if (await cdpAlive()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Chromium did not open its debugging port');
}

// Close the active ComfyUI workflow tab without the "Save Changes?" prompt (what shift+click on the tab's × does).
// After queuePrompt a widget may have changed (e.g. seed control "increment"), which marks the tab modified;
// mark it clean first, close through the normal command (so ComfyUI switches tabs properly), and fall back
// to "Close anyway" if a prompt still shows up.
export async function closeActiveWorkflow(page) {
  const closing = page.evaluate(() => {
    const ct = window.app.extensionManager.workflow.activeWorkflow?.changeTracker;
    if (ct) { ct.reset(); ct.updateModified(); }
    return window.app.extensionManager.command.execute('Workspace.CloseWorkflow');
  });
  const prompt = page.getByRole('button', { name: 'Close anyway' });
  const done = await Promise.race([closing.then(() => true), prompt.waitFor({ timeout: 5000 }).then(() => false).catch(() => true)]);
  if (!done) { await prompt.click(); await closing; }
}

// Returns { browser, page } with ComfyUI loaded and its app object ready.
export async function comfyPage() {
  await ensureChrome();
  const browser = await chromium.connectOverCDP(cdpUrl);
  const ctx = browser.contexts()[0] || await browser.newContext();
  let page = ctx.pages().find((p) => p.url().startsWith(config.comfyUrl));
  if (!page) {
    page = ctx.pages().find((p) => p.url() === 'about:blank') || await ctx.newPage();
    await page.goto(config.comfyUrl, { waitUntil: 'domcontentloaded' });
  }
  await page.bringToFront();
  await page.waitForFunction(() => window.app?.graph && typeof window.app.loadGraphData === 'function', null, { timeout: 60_000, polling: 500 }); // timer, not the default repaint polling: a locked or sleeping display doesn't repaint
  return { browser, page };
}
