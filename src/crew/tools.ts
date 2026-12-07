import { z } from 'zod';
import { defineTool, type AgentTool } from '../llm/tool.js';
import type { ReviewWorkspace } from './workspace.js';

const MAX_LINES_PER_READ = 250;
const MAX_SEARCH_HITS = 30;

const pathSchema = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (p) => !p.startsWith('/') && !p.split('/').includes('..'),
    'must be a relative path inside the repo',
  )
  .describe('File path relative to the repository root, e.g. src/app.ts');

/** Read-only tools the specialists and the verifier use to check their claims. */
export function buildReviewTools(ws: ReviewWorkspace): AgentTool[] {
  const readFile = defineTool({
    name: 'read_file',
    description:
      'Read a file as it is at the head of the PR, with line numbers. Use it to see code around a change ' +
      `or code the diff depends on. Returns at most ${MAX_LINES_PER_READ} lines per call.`,
    schema: z.object({
      path: pathSchema,
      start_line: z.number().int().optional().describe('First line to return (1-based).'),
      end_line: z.number().int().optional().describe('Last line to return.'),
    }),
    async run({ path, start_line, end_line }) {
      const content = await ws.readFile(path);
      if (content === null) {
        if (!ws.canReadFiles) {
          return 'Full file contents are not available for this review (only a diff was provided). Use get_file_diff.';
        }
        return `File not found at the PR head: ${path}`;
      }
      const lines = content.replace(/\r\n/g, '\n').split('\n');
      const start = Math.max(1, start_line ?? 1);
      const end = Math.min(
        lines.length,
        end_line ?? start + MAX_LINES_PER_READ - 1,
        start + MAX_LINES_PER_READ - 1,
      );
      if (start > lines.length) return `${path} has only ${lines.length} lines.`;
      const body = lines
        .slice(start - 1, end)
        .map((text, index) => `${String(start + index).padStart(4)} | ${text}`)
        .join('\n');
      return `${path} (lines ${start}-${end} of ${lines.length})\n${body}`;
    },
  });

  const searchDiff = defineTool({
    name: 'search_diff',
    description:
      'Case-insensitive text search over every line of the diff (added, removed and context). ' +
      'Returns matching lines with their file and new-file line number.',
    schema: z.object({ query: z.string().min(2).max(200).describe('Text to look for.') }),
    run({ query }) {
      const needle = query.toLowerCase();
      const hits: string[] = [];
      for (const file of ws.files) {
        for (const hunk of file.hunks) {
          for (const line of hunk.lines) {
            if (!line.text.toLowerCase().includes(needle)) continue;
            const marker = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
            const where =
              line.newLine === null ? `${file.path} (removed)` : `${file.path}:${line.newLine}`;
            hits.push(`${marker} ${where}: ${line.text.trim()}`);
          }
        }
      }
      if (hits.length === 0) return `No lines in the diff contain "${query}".`;
      const shown = hits.slice(0, MAX_SEARCH_HITS);
      const more =
        hits.length > shown.length ? `\n(${hits.length - shown.length} more not shown)` : '';
      return `${hits.length} match(es) for "${query}":\n${shown.join('\n')}${more}`;
    },
  });

  const getFileDiff = defineTool({
    name: 'get_file_diff',
    description: 'Show the diff for one changed file, with new-file line numbers.',
    schema: z.object({ path: pathSchema }),
    run({ path }) {
      const diff = ws.fileDiff(path);
      if (diff) return diff;
      const changed = ws.files.map((f) => f.path).join(', ');
      return `${path} is not changed in this PR. Changed files: ${changed}`;
    },
  });

  return [readFile, searchDiff, getFileDiff];
}
