/** What the crew reviews: a GitHub PR, a pasted diff, or the bundled sample. */
export interface ReviewSource {
  kind: 'github' | 'diff' | 'sample';
  title: string;
  description: string;
  url?: string;
  /** "owner/name" */
  repo?: string;
  number?: number;
  author?: string;
  baseRef?: string;
  headRef?: string;
  /** Unified diff of the whole change. */
  diff: string;
  /** Reads a file as it is at the PR head; null when it doesn't exist. Absent for diff-only input. */
  readFile?: (path: string) => Promise<string | null>;
}
