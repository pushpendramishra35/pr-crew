import { NestFactory } from '@nestjs/core';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { lastValueFrom, tap } from 'rxjs';
import { AppModule } from './app.module.js';
import { SEVERITY_RANK } from './crew/findings.js';
import { ROSTER } from './crew/roster.js';
import { severitySchema } from './crew/schemas.js';
import type { RunEvent } from './crew/types.js';
import type { CreateReviewInput } from './reviews/reviews.schemas.js';
import { ReviewsService } from './reviews/reviews.service.js';

const HELP = `Usage:
  npm run review -- <github-pr-url>     review a pull request
  npm run review -- --diff <file>       review a diff file (- reads stdin)
  npm run review -- --sample            review the bundled sample PR

Options:
  --out <file>        write the markdown review to a file instead of stdout
  --json <file>       also write the full result as JSON
  --fail-on <level>   exit with code 2 if a finding is at or above this
                      severity (critical, high, medium, low)
  --verbose           print the agents' reasoning as they work
  -h, --help          show this help`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    sample: { type: 'boolean' },
    diff: { type: 'string' },
    out: { type: 'string' },
    json: { type: 'string' },
    'fail-on': { type: 'string' },
    verbose: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

const color = process.stderr.isTTY;
const paint = (code: number) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const dim = paint(2);
const green = paint(32);
const red = paint(31);
const bold = paint(1);
const log = (line: string) => process.stderr.write(`${line}\n`);

async function readDiff(path: string): Promise<string> {
  if (path !== '-') return readFile(path, 'utf8');
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function print(event: RunEvent): void {
  const name = 'agentId' in event ? ROSTER[event.agentId].name.padEnd(16) : '';
  switch (event.type) {
    case 'run.started':
      log(
        bold(`Reviewing ${event.source}`) +
          dim(event.mode === 'demo' ? ' (demo mode)' : ' via OpenRouter'),
      );
      break;
    case 'pr.loaded':
      log(dim(`${event.pr.files.length} files, +${event.pr.additions} -${event.pr.deletions}`));
      break;
    case 'agent.started':
      log(dim(`  ${name} started (${event.model})`));
      break;
    case 'agent.reasoning':
      if (values.verbose) log(dim(`  ${name} ${event.text.replace(/\s+/g, ' ')}`));
      break;
    case 'agent.tool':
      log(
        dim(`  ${name} ${event.tool} ${event.args}${event.ok ? '' : ` failed: ${event.detail}`}`),
      );
      break;
    case 'agent.completed': {
      const cost = event.usage.costUsd === null ? '' : ` · $${event.usage.costUsd.toFixed(3)}`;
      log(
        green(`✓ ${name} ${event.summary}`) +
          dim(` · ${(event.durationMs / 1000).toFixed(1)}s${cost}`),
      );
      break;
    }
    case 'agent.failed':
      log(red(`✗ ${name} ${event.error}`));
      break;
    case 'agent.skipped':
      log(dim(`- ${name} skipped: ${event.reason}`));
      break;
    case 'run.failed':
      log(red(`Review failed: ${event.error}`));
      break;
  }
}

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

let input: CreateReviewInput;
if (values.sample) input = { source: 'sample' };
else if (values.diff)
  input = { source: 'diff', diff: await readDiff(values.diff), title: values.diff };
else if (positionals[0]) input = { source: 'github', prUrl: positionals[0] };
else {
  console.error(HELP);
  process.exit(1);
}

const failOn = values['fail-on'] ? severitySchema.safeParse(values['fail-on']) : null;
if (failOn && !failOn.success) {
  console.error('--fail-on must be one of: critical, high, medium, low');
  process.exit(1);
}

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
const reviews = app.get(ReviewsService);
let exitCode = 0;

try {
  const { id } = await reviews.start(input);
  await lastValueFrom(reviews.events(id).pipe(tap(print)), { defaultValue: undefined });
  const { result } = reviews.snapshot(id);

  if (!result) {
    exitCode = 1;
  } else {
    const cost = result.usage.costUsd === null ? '' : `, $${result.usage.costUsd.toFixed(3)}`;
    log(
      bold(`\n${result.review.verdict.replace('_', ' ')}: `) +
        `${result.findings.length} findings, ${result.filtered.length} dropped by the verifier ` +
        dim(`(${(result.durationMs / 1000).toFixed(1)}s${cost})\n`),
    );
    if (values.out) await writeFile(values.out, `${result.markdown}\n`);
    else console.log(result.markdown);
    if (values.json) await writeFile(values.json, JSON.stringify(result, null, 2));

    if (failOn?.success) {
      const threshold = SEVERITY_RANK[failOn.data];
      if (result.findings.some((f) => SEVERITY_RANK[f.severity] <= threshold)) exitCode = 2;
    }
  }
} catch (error) {
  log(red((error as Error).message));
  exitCode = 1;
} finally {
  await app.close();
}

process.exitCode = exitCode;
