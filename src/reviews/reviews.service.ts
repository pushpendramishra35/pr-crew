import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ReplaySubject, type Observable } from 'rxjs';
import { AGENT_IDS, crewConfig, type CrewConfig } from '../config/crew.config.js';
import { CrewService } from '../crew/crew.service.js';
import type { ReviewSource } from '../crew/review-source.js';
import { ROSTER } from '../crew/roster.js';
import type { ReviewResult, RunEvent, RunEventBody } from '../crew/types.js';
import { loadSamplePr } from '../demo/sample-pr.js';
import { parseUnifiedDiff } from '../github/diff.js';
import { GithubService, parsePullRequestUrl } from '../github/github.service.js';
import { CHAT_CLIENT, type ChatClient } from '../llm/chat-client.js';
import type { CreateReviewInput } from './reviews.schemas.js';

type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled';

interface Run {
  id: string;
  status: RunStatus;
  createdAt: string;
  source: string;
  seq: number;
  events: ReplaySubject<RunEvent>;
  controller: AbortController;
  result: ReviewResult | null;
  error: string | null;
}

export interface RunSnapshot {
  id: string;
  status: RunStatus;
  createdAt: string;
  source: string;
  error: string | null;
  result: ReviewResult | null;
}

/** Finished runs kept in memory for late viewers. Running ones are never dropped. */
const MAX_KEPT_RUNS = 50;

/**
 * Starts crew runs and keeps them in memory. Each run's events go through a
 * ReplaySubject, so a client that connects late (or reconnects) still gets the
 * whole story from the first event.
 */
@Injectable()
export class ReviewsService implements OnApplicationShutdown {
  private readonly logger = new Logger(ReviewsService.name);
  private readonly runs = new Map<string, Run>();

  constructor(
    private readonly crew: CrewService,
    private readonly github: GithubService,
    @Inject(CHAT_CLIENT) private readonly chat: ChatClient,
    @Inject(crewConfig.KEY) private readonly config: CrewConfig,
  ) {}

  meta() {
    return {
      mode: this.config.mode,
      provider: this.chat.provider,
      agents: AGENT_IDS.map((id) => ({
        id,
        name: ROSTER[id].name,
        stage: ROSTER[id].stage,
        tag: ROSTER[id].tag,
        blurb: ROSTER[id].blurb,
        model: this.config.models[id],
      })),
      limits: this.config.limits,
    };
  }

  async start(input: CreateReviewInput): Promise<{ id: string }> {
    this.assertCapacity();
    const source = await this.resolveSource(input);
    this.assertSize(source);
    this.assertCapacity();

    const run: Run = {
      id: randomUUID(),
      status: 'running',
      createdAt: new Date().toISOString(),
      source: this.describeSource(source),
      seq: 0,
      events: new ReplaySubject<RunEvent>(),
      controller: new AbortController(),
      result: null,
      error: null,
    };
    this.runs.set(run.id, run);
    this.prune();

    this.emit(run, {
      type: 'run.started',
      mode: this.config.mode,
      provider: this.chat.provider,
      source: run.source,
      models: this.config.models,
    });
    void this.execute(run, source);
    return { id: run.id };
  }

  events(id: string): Observable<RunEvent> {
    return this.find(id).events.asObservable();
  }

  snapshot(id: string): RunSnapshot {
    const { status, createdAt, source, error, result } = this.find(id);
    return { id, status, createdAt, source, error, result };
  }

  cancel(id: string): RunSnapshot {
    const run = this.find(id);
    if (run.status === 'running') run.controller.abort(new Error('Cancelled'));
    return this.snapshot(id);
  }

  onApplicationShutdown(): void {
    for (const run of this.runs.values()) {
      if (run.status === 'running') run.controller.abort(new Error('Server shutting down'));
    }
  }

  private async execute(run: Run, source: ReviewSource): Promise<void> {
    try {
      const outcome = await this.crew.review(
        source,
        (event) => this.emit(run, event),
        run.controller.signal,
      );
      run.result = {
        ...outcome,
        runId: run.id,
        mode: this.config.mode,
        provider: this.chat.provider,
      };
      run.status = 'completed';
      this.emit(run, { type: 'run.completed', result: run.result });
    } catch (error) {
      const cancelled = run.controller.signal.aborted;
      run.status = cancelled ? 'cancelled' : 'failed';
      run.error = cancelled ? 'The review was cancelled.' : (error as Error).message;
      if (!cancelled) this.logger.error(`Run ${run.id} failed: ${run.error}`);
      this.emit(run, { type: 'run.failed', error: run.error });
    } finally {
      run.events.complete();
    }
  }

  private emit(run: Run, body: RunEventBody): void {
    run.seq += 1;
    run.events.next({
      ...body,
      runId: run.id,
      seq: run.seq,
      at: new Date().toISOString(),
    } as RunEvent);
  }

  private find(id: string): Run {
    const run = this.runs.get(id);
    if (!run) throw new NotFoundException(`No review with id ${id}. Runs are kept in memory only.`);
    return run;
  }

  private assertCapacity(): void {
    const running = [...this.runs.values()].filter((r) => r.status === 'running').length;
    if (running >= this.config.limits.maxConcurrentRuns) {
      throw new HttpException(
        'The crew is busy with other reviews. Try again in a minute.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async resolveSource(input: CreateReviewInput): Promise<ReviewSource> {
    if (input.source === 'sample') return loadSamplePr();

    if (this.config.mode === 'demo') {
      throw new BadRequestException(
        'Demo mode can only replay the bundled sample PR. Set OPENROUTER_API_KEY to review your own pull requests.',
      );
    }
    if (input.source === 'github') {
      const ref = parsePullRequestUrl(input.prUrl);
      if (!ref) {
        throw new BadRequestException(
          'That does not look like a pull request URL. Expected https://github.com/owner/repo/pull/123',
        );
      }
      return this.github.loadPullRequest(ref);
    }
    return {
      kind: 'diff',
      title: input.title || 'Pasted diff',
      description: '',
      diff: input.diff,
    };
  }

  private assertSize(source: ReviewSource): void {
    const { maxDiffChars, maxFiles } = this.config.limits;
    if (source.diff.length > maxDiffChars) {
      throw new PayloadTooLargeException(
        `This diff is ${Math.round(source.diff.length / 1000)}k characters; the limit is ${Math.round(maxDiffChars / 1000)}k (CREW_MAX_DIFF_CHARS).`,
      );
    }
    const files = parseUnifiedDiff(source.diff);
    if (files.length === 0) {
      throw new BadRequestException('No file changes found. Paste the output of `git diff`.');
    }
    if (files.length > maxFiles) {
      throw new PayloadTooLargeException(
        `This change touches ${files.length} files; the limit is ${maxFiles} (CREW_MAX_FILES).`,
      );
    }
  }

  private describeSource(source: ReviewSource): string {
    if (source.kind === 'github') return source.url ?? `${source.repo}#${source.number}`;
    if (source.kind === 'sample') return `sample: ${source.repo}#${source.number}`;
    return source.title;
  }

  private prune(): void {
    const finished = [...this.runs.values()].filter((r) => r.status !== 'running');
    const excess = this.runs.size - MAX_KEPT_RUNS;
    for (const run of finished.slice(0, Math.max(0, excess))) this.runs.delete(run.id);
  }
}
