// Lyrics live in project.yaml → music.lyrics. Approval stores a hash of the approved text in
// music.lyrics_approved so `build music` can refuse unapproved or since-edited lyrics.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import YAML from 'yaml';
import { projectDir, assertSlug } from './config.js';

const norm = (s) => String(s ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim() + '\n';
export const lyricsHash = (s) => createHash('sha256').update(norm(s)).digest('hex').slice(0, 12);

function specFile(slug) {
  assertSlug(slug, 'project');
  return path.join(projectDir(slug), 'project.yaml');
}

export function lyricsStatus(music) {
  const lyrics = music?.lyrics;
  if (lyrics == null) return null;
  const approved = music.lyrics_approved || null;
  const hash = lyricsHash(lyrics);
  return { lyrics: norm(lyrics), hash, approved, isApproved: !!approved && approved.hash === hash };
}

export function getLyrics(slug) {
  return lyricsStatus(YAML.parse(fs.readFileSync(specFile(slug), 'utf8'))?.music);
}

// Saves lyrics with a surgical text edit (only the `  lyrics: |` block and the `  lyrics_approved:` line
// change, so the rest of project.yaml keeps its comments and layout). approve=true also stamps approval.
export function saveLyrics(slug, lyrics, { approve = false } = {}) {
  const file = specFile(slug);
  const src = fs.readFileSync(file, 'utf8');
  const text = norm(lyrics);
  if (text.trim() === '') throw new Error('Lyrics are empty');

  const lines = src.split('\n');
  const start = lines.findIndex((l) => /^  lyrics:\s*\|/.test(l));
  if (start < 0) throw new Error('project.yaml has no `  lyrics: |` block under music');
  let end = start + 1;
  while (end < lines.length && (lines[end].trim() === '' || /^ {4}/.test(lines[end]))) end++;
  while (end > start + 1 && lines[end - 1].trim() === '') end--; // keep blank separator lines outside the block

  const block = ['  lyrics: |', ...text.replace(/\n$/, '').split('\n').map((l) => (l ? `    ${l}` : ''))];
  const prev = YAML.parse(src)?.music?.lyrics_approved;
  const out = [...lines.slice(0, start), ...block, ...lines.slice(end)].filter((l) => !/^  lyrics_approved:/.test(l));
  if (!approve && prev?.hash === lyricsHash(text)) { // unchanged → stays approved
    const after = out.findIndex((l) => /^  lyrics:\s*\|/.test(l)) + block.length;
    out.splice(after, 0, `  lyrics_approved: { at: "${prev.at instanceof Date ? prev.at.toISOString() : prev.at}", hash: "${prev.hash}" }`);
  }
  if (approve) {
    const stamp = { at: new Date().toISOString(), hash: lyricsHash(text) };
    const after = out.findIndex((l) => /^  lyrics:\s*\|/.test(l)) + block.length;
    out.splice(after, 0, `  lyrics_approved: { at: "${stamp.at}", hash: "${stamp.hash}" }`);
    fs.appendFileSync(path.join(projectDir(slug), 'approvals.log'),
      JSON.stringify({ at: stamp.at, kind: 'lyrics', project: slug, hash: stamp.hash }) + '\n');
  }
  const result = out.join('\n');
  const check = YAML.parse(result)?.music;
  if (norm(check?.lyrics) !== text) throw new Error('Internal error: lyrics did not round-trip; project.yaml left unchanged');
  fs.writeFileSync(file, result);
  return getLyrics(slug);
}
