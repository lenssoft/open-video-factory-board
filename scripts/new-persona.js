// npm run new-persona -- <slug>
import fs from 'node:fs';
import path from 'node:path';
import { assertSlug, personaDir, parseArgs, run } from '../lib/config.js';

run(() => {
  const { pos } = parseArgs();
  const [slug] = pos;
  assertSlug(slug, 'persona');
  const dir = personaDir(slug);
  if (fs.existsSync(dir)) throw new Error(`Persona already exists: ${dir}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'persona.yaml'), `name: ""
# Short, stable description reused in scene prompts (face, hair, build, signature outfit).
description: ""
variants: 4
# Reference portrait generated with z-image-turbo; the approved image is copied into this folder
# and fed to qwen-image as the identity reference for keyframes.
image:
  width: 1024
  height: 1024
  prompt: ""
`);
  console.log(`created ${path.relative(process.cwd(), dir)}/persona.yaml`);
});
