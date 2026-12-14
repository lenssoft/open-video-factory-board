// Opens (or reuses) the automation Chromium window on ComfyUI.
import { comfyPage } from '../lib/browser.js';
import { config, run } from '../lib/config.js';

run(async () => {
  const { browser } = await comfyPage();
  console.log(`ComfyUI ready at ${config.comfyUrl} (window stays open)`);
  await browser.close(); // detaches CDP only; the window keeps running
});
