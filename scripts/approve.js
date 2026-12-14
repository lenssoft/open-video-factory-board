// Step 7: approve a generation → copied into the project's output/<kind>/ (or the persona folder).
//   npm run approve -- vs/<project>/<kind>/<file>     (path relative to ComfyUI output/)
import { parseArgs, run } from '../lib/config.js';
import { approve } from '../lib/assets.js';

run(() => {
  const { pos } = parseArgs();
  if (!pos.length) throw new Error('usage: npm run approve -- <path relative to ComfyUI output/>');
  for (const rel of pos) console.log(`approved → ${approve(rel)}`);
});
