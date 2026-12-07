import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReviewSource } from '../crew/review-source.js';

// src/demo -> repo root, and the same from dist/demo after a build.
const SAMPLE_DIR = fileURLToPath(new URL('../../samples/acme-api-pr-42/', import.meta.url));
const FILES_DIR = resolve(SAMPLE_DIR, 'files');

/** The bundled sample PR: a small Express change with a handful of planted problems. */
export async function loadSamplePr(): Promise<ReviewSource> {
  const meta = JSON.parse(await readFile(resolve(SAMPLE_DIR, 'pr.json'), 'utf8'));
  const diff = await readFile(resolve(SAMPLE_DIR, 'pr.diff'), 'utf8');
  return {
    kind: 'sample',
    title: meta.title,
    description: meta.description,
    repo: meta.repo,
    number: meta.number,
    author: meta.author,
    baseRef: meta.baseRef,
    headRef: meta.headRef,
    diff,
    async readFile(path) {
      const target = resolve(FILES_DIR, path);
      const rel = relative(FILES_DIR, target);
      if (rel.startsWith('..') || isAbsolute(rel)) return null;
      try {
        return await readFile(target, 'utf8');
      } catch {
        return null;
      }
    },
  };
}
