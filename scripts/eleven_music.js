// Instrumental music via the ElevenLabs Music API (POST /v1/music) instead of ACE-Step, for one music item.
//
//   node scripts/eleven_music.js <project> --item <name> [--variants N]
//
// Reads project.yaml → music.items.<name>:
//   source: elevenlabs
//   prompt: "light upbeat pop instrumental …"   # plain-language description
//   length: 52                                  # seconds (3–300)
//   model: music_v2_5                           # default; music_v1 is deprecated (removed 2027-01-31)
//   variants: 2                                 # each variant is a paid generation
//   output_format: mp3_48000_192
// or, for exact timing, a composition plan instead of prompt/length (music_v1):
//   styles: [cinematic strings, light pop]      # global
//   sections: [{ name: Intro, seconds: 3, styles: [solo violins, dramatic] }, …]   # 3–120 s each
// or several concepts at once: plans: { <name>: { styles, avoid, sections } } (one run each; --plan <name> for one)
//
// Writes <ComfyUI output>/vs/<project>/music/<baseName>_00001.mp3 with the usual naming (seed field s0: prompt mode
// takes no seed), so the Music tab lists and approves it like a ComfyUI take, plus <baseName>.elevenlabs.json in
// workflows/music/. ELEVENLABS_API_KEY comes from .env (never logged).
import fs from 'node:fs';
import path from 'node:path';
import { loadProject, projectDir, paths, assertShare, parseArgs, run } from '../lib/config.js';
import { baseName, nextRun } from '../lib/naming.js';
import { loadEnv } from '../lib/env.js';

run(async () => {
  loadEnv();
  if (!process.env.ELEVENLABS_API_KEY) throw new Error('ELEVENLABS_API_KEY missing from .env');
  const { pos, opts } = parseArgs();
  const [slug] = pos;
  const item = opts.item;
  if (!slug || !item) throw new Error('usage: eleven_music.js <project> --item <name> [--variants N]');
  const cfg = loadProject(slug).music?.items?.[item];
  if (!cfg?.prompt && !cfg?.sections && !cfg?.plans) throw new Error(`project.yaml has no music.items.${item}.prompt, .sections or .plans`);
  assertShare();

  const kind = 'music';
  const wfDir = path.join(projectDir(slug), 'workflows', kind);
  const outDir = path.join(paths.comfyOutRoot, slug, kind);
  fs.mkdirSync(wfDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  // plans: { <name>: { styles, avoid, sections } } → each plan (or only --plan <name>) is its own run of the item,
  // so different concepts sit side by side in the Music tab and the cut keeps using the item.
  const plans = cfg.plans ? Object.entries(cfg.plans).filter(([n]) => !opts.plan || n === opts.plan) : [[null, cfg]];
  if (!plans.length) throw new Error(`no plan "${opts.plan}" in music.items.${item}.plans`);
  for (const [planName, plan] of plans) await generate(planName, { ...cfg, ...plan });

  async function generate(planName, cfg) {
  const runNo = nextRun(wfDir, slug, kind, item);
  const variants = Number(opts.variants || cfg.variants || 2);
  // sections → a composition plan with exact section lengths (music_v1's MusicPrompt schema; v2's chunk plan differs)
  const model = cfg.model || (cfg.sections ? 'music_v1' : 'music_v2_5');
  const format = cfg.output_format || (model === 'music_v1' ? 'mp3_44100_192' : 'mp3_48000_192');
  const body = cfg.sections
    ? {
      model_id: model, respect_sections_durations: true,
      composition_plan: {
        positive_global_styles: cfg.styles || [], negative_global_styles: cfg.avoid || ['vocals', 'singing', 'spoken words'],
        sections: cfg.sections.map((x) => ({ section_name: x.name, positive_local_styles: x.styles || [], negative_local_styles: x.avoid || [], duration_ms: Math.round(x.seconds * 1000), lines: [] })),
      },
    }
    : { prompt: cfg.prompt, music_length_ms: Math.round(Number(cfg.length || 30) * 1000), model_id: model, force_instrumental: cfg.instrumental !== false };

  for (let variant = 1; variant <= variants; variant++) {
    const meta = { project: slug, kind, item, run: runNo, variant, seed: 0 };
    const name = baseName(meta);
    const url = new URL('/v1/music', 'https://api.elevenlabs.io');
    url.searchParams.set('output_format', format);
    const res = await fetch(url, { method: 'POST', headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`ElevenLabs POST /v1/music → ${res.status}: ${(await res.text()).slice(0, 500)}`);
    const out = path.join(outDir, `${name}_00001.mp3`);
    fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
    const songId = res.headers.get('song-id') || res.headers.get('x-song-id') || null;
    fs.writeFileSync(path.join(wfDir, `${name}.elevenlabs.json`), JSON.stringify({
      source: 'elevenlabs', endpoint: '/v1/music', plan: planName, ...body, output_format: format, song_id: songId, builtAt: new Date().toISOString(), ...meta,
    }, null, 2));
    console.log(`${item}${planName ? ` (${planName})` : ''} v${variant} → ${path.relative(paths.comfyOutput, out)}`);
  }
  console.log(`run r${String(runNo).padStart(2, '0')}${planName ? ` (${planName})` : ''} done. Review in the Music tab.`);
  }
});
