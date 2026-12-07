import { renderDiff, renderFileDiff, type ChangedFile } from '../github/diff.js';
import type { ReviewSource } from './review-source.js';

const DIFF_BUDGET = 60_000;

function normalize(path: string): string {
  return path.trim().replace(/^\.?\//, '');
}

/** The parsed PR plus cached access to file contents, shared by every agent in a run. */
export class ReviewWorkspace {
  private readonly fileCache = new Map<string, Promise<string | null>>();

  constructor(
    readonly source: ReviewSource,
    readonly files: ChangedFile[],
  ) {}

  get canReadFiles(): boolean {
    return this.source.readFile !== undefined;
  }

  findFile(path: string): ChangedFile | undefined {
    const wanted = normalize(path);
    return this.files.find((file) => file.path === wanted);
  }

  readFile(path: string): Promise<string | null> {
    const key = normalize(path);
    let cached = this.fileCache.get(key);
    if (!cached) {
      cached = this.source.readFile ? this.source.readFile(key) : Promise.resolve(null);
      this.fileCache.set(key, cached);
      // Don't cache failures; a retry may succeed.
      cached.catch(() => this.fileCache.delete(key));
    }
    return cached;
  }

  diff(maxChars = DIFF_BUDGET): string {
    return renderDiff(this.files, maxChars);
  }

  fileDiff(path: string): string | null {
    const file = this.findFile(path);
    return file ? renderFileDiff(file) : null;
  }

  fileList(): string {
    return this.files
      .map((f) => `- ${f.path} (${f.status}, +${f.additions} -${f.deletions})`)
      .join('\n');
  }
}
