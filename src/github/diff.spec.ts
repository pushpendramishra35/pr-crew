import { parseUnifiedDiff, renderDiff, renderFileDiff } from './diff.js';

const GIT_DIFF = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -10,4 +10,5 @@ export function main() {
   const a = 1;
-  const b = 2;
+  const b = 3;
+  const c = 4;
   return a + b;
 }
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+export const x = 1;
+export const y = 2;
diff --git a/src/old.ts b/src/old.ts
deleted file mode 100644
index 4444444..0000000
--- a/src/old.ts
+++ /dev/null
@@ -1 +0,0 @@
-export const gone = true;
diff --git a/src/before.ts b/src/after.ts
similarity index 90%
rename from src/before.ts
rename to src/after.ts
index 5555555..6666666 100644
--- a/src/before.ts
+++ b/src/after.ts
@@ -1,2 +1,2 @@
-export const name = 'before';
+export const name = 'after';
 export const same = true;
diff --git a/logo.png b/logo.png
index 7777777..8888888 100644
Binary files a/logo.png and b/logo.png differ
`;

describe('parseUnifiedDiff', () => {
  const files = parseUnifiedDiff(GIT_DIFF);
  const byPath = (path: string) => files.find((f) => f.path === path)!;

  it('finds every file with its status', () => {
    expect(files.map((f) => [f.path, f.status])).toEqual([
      ['src/app.ts', 'modified'],
      ['src/new.ts', 'added'],
      ['src/old.ts', 'deleted'],
      ['src/after.ts', 'renamed'],
      ['logo.png', 'modified'],
    ]);
  });

  it('counts additions and deletions', () => {
    expect(byPath('src/app.ts')).toMatchObject({ additions: 2, deletions: 1 });
    expect(byPath('src/new.ts')).toMatchObject({ additions: 2, deletions: 0 });
    expect(byPath('src/old.ts')).toMatchObject({ additions: 0, deletions: 1 });
  });

  it('tracks line numbers on both sides', () => {
    const lines = byPath('src/app.ts').hunks[0].lines;
    expect(lines.map((l) => [l.kind, l.oldLine, l.newLine])).toEqual([
      ['ctx', 10, 10],
      ['del', 11, null],
      ['add', null, 11],
      ['add', null, 12],
      ['ctx', 12, 13],
      ['ctx', 13, 14],
    ]);
  });

  it('keeps the old path of a rename and flags binary files', () => {
    expect(byPath('src/after.ts').oldPath).toBe('src/before.ts');
    expect(byPath('logo.png').binary).toBe(true);
  });

  it('reads plain diff -u output without git headers', () => {
    const plain = [
      '--- config.ini\t2026-01-01 10:00:00',
      '+++ config.ini\t2026-01-02 10:00:00',
      '@@ -1,2 +1,2 @@',
      ' [server]',
      '-port=80',
      '+port=8080',
    ].join('\n');
    const [file] = parseUnifiedDiff(plain);
    expect(file).toMatchObject({ path: 'config.ini', additions: 1, deletions: 1 });
  });

  it('handles CRLF line endings', () => {
    expect(parseUnifiedDiff(GIT_DIFF.replace(/\n/g, '\r\n'))).toHaveLength(5);
  });

  it('returns nothing for text that is not a diff', () => {
    expect(parseUnifiedDiff('hello\nworld')).toEqual([]);
  });
});

describe('renderFileDiff', () => {
  it('puts new-file line numbers in a left column', () => {
    const [file] = parseUnifiedDiff(GIT_DIFF);
    const rendered = renderFileDiff(file);
    expect(rendered).toContain('### src/app.ts (modified, +2 -1)');
    expect(rendered).toContain('+   11 |   const b = 3;');
    expect(rendered).toContain('-      |   const b = 2;');
  });
});

describe('renderDiff', () => {
  it('stops at the budget and names the files it left out', () => {
    const files = parseUnifiedDiff(GIT_DIFF);
    const rendered = renderDiff(files, 300);
    expect(rendered).toContain('### src/app.ts');
    expect(rendered).toMatch(/Diff truncated.*src\/new\.ts/);
  });

  it('always includes the first file even if it is over budget', () => {
    const files = parseUnifiedDiff(GIT_DIFF);
    expect(renderDiff(files, 10)).toContain('### src/app.ts');
  });
});
