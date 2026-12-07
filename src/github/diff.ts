export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx';
  text: string;
  /** Line number in the new version of the file; null for deleted lines. */
  newLine: number | null;
  /** Line number in the old version of the file; null for added lines. */
  oldLine: number | null;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface ChangedFile {
  path: string;
  oldPath: string | null;
  status: FileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
  hunks: DiffHunk[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** "a/src/x.ts" -> "src/x.ts"; "/dev/null" -> null. Drops a trailing timestamp. */
function headerPath(raw: string): string | null {
  const value = raw.split('\t')[0].trim();
  if (value === '/dev/null') return null;
  return value.replace(/^[ab]\//, '');
}

function newFile(path: string, oldPath: string | null): ChangedFile {
  return {
    path,
    oldPath,
    status: 'modified',
    additions: 0,
    deletions: 0,
    binary: false,
    hunks: [],
  };
}

/**
 * Parses `git diff` output (and plain `diff -u` output) into files and hunks,
 * tracking old and new line numbers for every line.
 */
export function parseUnifiedDiff(diff: string): ChangedFile[] {
  const lines = diff.replace(/\r\n/g, '\n').split('\n');
  const files: ChangedFile[] = [];
  let file: ChangedFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      file = newFile(match?.[2] ?? '', match?.[1] ?? null);
      files.push(file);
      hunk = null;
      continue;
    }

    // A plain unified diff has no "diff --git" line: a ---/+++ pair starts a file.
    if (
      line.startsWith('--- ') &&
      lines[i + 1]?.startsWith('+++ ') &&
      (file === null || hunk !== null) &&
      HUNK_HEADER.test(lines[i + 2] ?? '')
    ) {
      const oldPath = headerPath(line.slice(4));
      const path = headerPath(lines[i + 1].slice(4));
      file = newFile(path ?? oldPath ?? '', oldPath);
      if (oldPath === null) file.status = 'added';
      if (path === null) file.status = 'deleted';
      files.push(file);
      hunk = null;
      i++;
      continue;
    }

    if (!file) continue;

    const header = HUNK_HEADER.exec(line);
    if (header) {
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      continue;
    }

    if (!hunk) {
      // Extended header lines between "diff --git" and the first hunk.
      if (line.startsWith('new file mode')) file.status = 'added';
      else if (line.startsWith('deleted file mode')) file.status = 'deleted';
      else if (line.startsWith('rename from ')) {
        file.oldPath = line.slice('rename from '.length);
        file.status = 'renamed';
      } else if (line.startsWith('rename to ')) file.path = line.slice('rename to '.length);
      else if (line.startsWith('Binary files') || line === 'GIT binary patch') file.binary = true;
      else if (line.startsWith('--- ')) {
        const oldPath = headerPath(line.slice(4));
        if (oldPath === null) file.status = 'added';
      } else if (line.startsWith('+++ ')) {
        const path = headerPath(line.slice(4));
        if (path === null) file.status = 'deleted';
        else file.path = path;
      }
      continue;
    }

    if (line.startsWith('+')) {
      hunk.lines.push({ kind: 'add', text: line.slice(1), newLine: newNo++, oldLine: null });
      file.additions++;
    } else if (line.startsWith('-')) {
      hunk.lines.push({ kind: 'del', text: line.slice(1), newLine: null, oldLine: oldNo++ });
      file.deletions++;
    } else if (line.startsWith(' ')) {
      hunk.lines.push({ kind: 'ctx', text: line.slice(1), newLine: newNo++, oldLine: oldNo++ });
    }
    // "\ No newline at end of file" and blank trailing lines carry no content.
  }

  return files.filter((f) => f.path !== '');
}

/**
 * Renders one file's changes with new-file line numbers in a left column, so
 * agents can cite exact lines:
 *
 *   + 32 |   const x = 1;
 *   -    |   const y = 2;
 */
export function renderFileDiff(file: ChangedFile): string {
  const status = file.status === 'renamed' ? `renamed from ${file.oldPath}` : file.status;
  const out = [`### ${file.path} (${status}, +${file.additions} -${file.deletions})`];
  if (file.binary) {
    out.push('(binary file, contents not shown)');
    return out.join('\n');
  }
  for (const hunk of file.hunks) {
    out.push(hunk.header);
    for (const line of hunk.lines) {
      const marker = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
      const number = line.newLine === null ? '' : String(line.newLine);
      out.push(`${marker} ${number.padStart(4)} | ${line.text}`);
    }
  }
  return out.join('\n');
}

/** Renders every file, stopping before `maxChars` and saying what was left out. */
export function renderDiff(files: ChangedFile[], maxChars: number): string {
  const parts: string[] = [];
  let used = 0;
  for (let index = 0; index < files.length; index++) {
    const rendered = renderFileDiff(files[index]);
    if (used + rendered.length > maxChars && parts.length > 0) {
      const rest = files.slice(index).map((f) => f.path);
      parts.push(
        `[Diff truncated to fit the context budget. ${rest.length} more file(s) not shown: ` +
          `${rest.join(', ')}. Use get_file_diff to read them.]`,
      );
      break;
    }
    parts.push(rendered);
    used += rendered.length;
  }
  return parts.join('\n\n');
}
