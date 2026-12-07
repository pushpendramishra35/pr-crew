import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { AGENT_IDS, crewConfig, type AgentId, type CrewConfig } from '../config/crew.config.js';
import { parseUnifiedDiff, type ChangedFile } from '../github/diff.js';
import { AgentError, AgentRunner } from '../llm/agent-runner.service.js';
import type { AgentTool } from '../llm/tool.js';
import { emptyUsage, sumUsage } from '../llm/usage.js';
import { applyVerdicts, fallbackPlan, fallbackReview, orderFindings } from './findings.js';
import { renderMarkdown } from './markdown.js';
import {
  leadPrompt,
  leadSystem,
  specialistPrompt,
  specialistSystem,
  triagePrompt,
  triageSystem,
  verifierPrompt,
  verifierSystem,
} from './prompts.js';
import type { ReviewSource } from './review-source.js';
import { ROSTER } from './roster.js';
import {
  finalReviewSchema,
  specialistReportSchema,
  SPECIALIST_IDS,
  triagePlanSchema,
  verificationSchema,
  type FinalReview,
  type TriagePlan,
  type Verification,
} from './schemas.js';
import { buildReviewTools } from './tools.js';
import type {
  AgentRunSummary,
  CandidateFinding,
  CrewEventBody,
  PrSummary,
  ReviewOutcome,
} from './types.js';
import { ReviewWorkspace } from './workspace.js';

const SUBMIT = {
  plan: {
    name: 'submit_plan',
    description: 'Hand in your triage plan.',
    schema: triagePlanSchema,
  },
  findings: {
    name: 'submit_findings',
    description: 'Hand in your findings. An empty list is a fine answer.',
    schema: specialistReportSchema,
  },
  verdicts: {
    name: 'submit_verdicts',
    description: 'Hand in exactly one verdict per finding ID.',
    schema: verificationSchema,
  },
  review: {
    name: 'submit_review',
    description: 'Hand in the final review.',
    schema: finalReviewSchema,
  },
};

interface Job<T> {
  system: string;
  prompt: string;
  tools: AgentTool[];
  submit: { name: string; description: string; schema: z.ZodType<T> };
  /** One line for the agent card when it finishes. */
  describe: (output: T) => string;
}

type Emit = (event: CrewEventBody) => void;

function summarizePr(source: ReviewSource, files: ChangedFile[]): PrSummary {
  return {
    kind: source.kind,
    title: source.title,
    url: source.url ?? null,
    repo: source.repo ?? null,
    number: source.number ?? null,
    author: source.author ?? null,
    baseRef: source.baseRef ?? null,
    headRef: source.headRef ?? null,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    files: files.map(({ path, status, additions, deletions }) => ({
      path,
      status,
      additions,
      deletions,
    })),
  };
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/**
 * Runs the review pipeline:
 *
 *   triage -> specialists (in parallel) -> verifier -> lead reviewer
 *
 * Each stage degrades instead of failing the whole run: no triage means every
 * specialist goes in, a failed specialist leaves a warning, a failed verifier
 * leaves findings unverified, and a failed lead falls back to a generated summary.
 */
@Injectable()
export class CrewService {
  constructor(
    private readonly runner: AgentRunner,
    @Inject(crewConfig.KEY) private readonly config: CrewConfig,
  ) {}

  async review(source: ReviewSource, emit: Emit, signal?: AbortSignal): Promise<ReviewOutcome> {
    const startedAt = Date.now();
    const files = parseUnifiedDiff(source.diff);
    if (files.length === 0) throw new Error('The diff has no file changes to review.');

    const ws = new ReviewWorkspace(source, files);
    const tools = buildReviewTools(ws);
    const pr = summarizePr(source, files);
    const summaries = new Map<AgentId, AgentRunSummary>();
    const warnings: string[] = [];
    emit({ type: 'pr.loaded', pr });

    const rethrowIfAborted = (error: unknown) => {
      if (signal?.aborted) throw error;
    };

    // 1. Triage decides who to send in.
    let plan: TriagePlan;
    try {
      plan = await this.runAgent(
        'triage',
        {
          system: triageSystem,
          prompt: triagePrompt(ws),
          tools,
          submit: SUBMIT.plan,
          describe: (p) =>
            `${p.risk} risk · ${plural(p.assignments.length, 'specialist')} dispatched`,
        },
        emit,
        summaries,
        signal,
      );
    } catch (error) {
      rethrowIfAborted(error);
      warnings.push('Triage failed, so every specialist was dispatched.');
      plan = fallbackPlan(files);
    }

    const assignments = plan.assignments.filter(
      (a, index, all) => all.findIndex((b) => b.specialist === a.specialist) === index,
    );
    for (const id of SPECIALIST_IDS) {
      if (!assignments.some((a) => a.specialist === id)) {
        this.skip(id, 'Triage did not dispatch this specialist.', emit, summaries);
      }
    }

    // 2. Specialists work in parallel.
    const reports = await Promise.allSettled(
      assignments.map((a) =>
        this.runAgent(
          a.specialist,
          {
            system: specialistSystem(a.specialist),
            prompt: specialistPrompt(ws, plan, a.focus),
            tools,
            submit: SUBMIT.findings,
            describe: (r) => plural(r.findings.length, 'finding'),
          },
          emit,
          summaries,
          signal,
        ),
      ),
    );
    signal?.throwIfAborted();

    const candidates: CandidateFinding[] = [];
    reports.forEach((report, index) => {
      const id = assignments[index].specialist;
      if (report.status === 'rejected') {
        warnings.push(
          `The ${ROSTER[id].name.toLowerCase()} agent failed, so that area was not reviewed.`,
        );
        return;
      }
      report.value.findings.forEach((finding, n) => {
        candidates.push({ ...finding, id: `${ROSTER[id].tag}-${n + 1}`, raisedBy: id });
      });
    });

    // 3. The verifier tries to knock each finding down.
    let verdicts: Verification['verdicts'] | null = null;
    if (candidates.length === 0) {
      this.skip('verifier', 'No findings to verify.', emit, summaries);
      verdicts = [];
    } else {
      try {
        const verification = await this.runAgent(
          'verifier',
          {
            system: verifierSystem,
            prompt: verifierPrompt(ws, candidates),
            tools,
            submit: SUBMIT.verdicts,
            describe: (v) => {
              const confirmed = v.verdicts.filter((x) => x.verdict === 'confirmed').length;
              return `${confirmed} of ${candidates.length} confirmed`;
            },
          },
          emit,
          summaries,
          signal,
        );
        verdicts = verification.verdicts;
      } catch (error) {
        rethrowIfAborted(error);
        warnings.push('Verification failed, so findings are shown unverified.');
      }
    }
    const { kept, filtered } = applyVerdicts(candidates, verdicts);

    // 4. The lead writes it up.
    let review: FinalReview;
    try {
      review = await this.runAgent(
        'lead',
        {
          system: leadSystem,
          prompt: leadPrompt(ws, plan, kept, filtered.length),
          tools: [],
          submit: SUBMIT.review,
          describe: (r) => r.verdict.replace('_', ' '),
        },
        emit,
        summaries,
        signal,
      );
    } catch (error) {
      rethrowIfAborted(error);
      warnings.push('The lead reviewer failed, so the summary was generated from the findings.');
      review = fallbackReview(kept);
    }

    const agents = AGENT_IDS.flatMap((id) => {
      const summary = summaries.get(id);
      return summary ? [summary] : [];
    });
    const outcome = {
      pr,
      plan,
      review,
      findings: orderFindings(kept, review.priorities),
      filtered,
      agents,
      usage: sumUsage(agents.map((a) => a.usage)),
      durationMs: Date.now() - startedAt,
      warnings,
    };
    return { ...outcome, markdown: renderMarkdown(outcome) };
  }

  private skip(
    agentId: AgentId,
    reason: string,
    emit: Emit,
    summaries: Map<AgentId, AgentRunSummary>,
  ): void {
    summaries.set(agentId, {
      agentId,
      model: this.config.models[agentId],
      status: 'skipped',
      turns: 0,
      durationMs: 0,
      usage: emptyUsage(),
      note: reason,
    });
    emit({ type: 'agent.skipped', agentId, reason });
  }

  private async runAgent<T>(
    agentId: AgentId,
    job: Job<T>,
    emit: Emit,
    summaries: Map<AgentId, AgentRunSummary>,
    signal?: AbortSignal,
  ): Promise<T> {
    const profile = ROSTER[agentId];
    const model = this.config.models[agentId];
    const startedAt = Date.now();
    emit({ type: 'agent.started', agentId, model });

    try {
      const result = await this.runner.run({
        agentId,
        model,
        system: job.system,
        prompt: job.prompt,
        tools: job.tools,
        submit: job.submit,
        effort: profile.effort,
        maxTurns: profile.maxTurns,
        signal,
        hooks: {
          onReasoning: (text) =>
            emit({ type: 'agent.reasoning', agentId, text: text.slice(0, 2_000) }),
          onToolCall: (call) => emit({ type: 'agent.tool', agentId, ...call }),
        },
      });
      const durationMs = Date.now() - startedAt;
      const summary = job.describe(result.output);
      summaries.set(agentId, {
        agentId,
        model: result.model,
        status: 'done',
        turns: result.turns,
        durationMs,
        usage: result.usage,
        note: summary,
      });
      emit({
        type: 'agent.completed',
        agentId,
        model: result.model,
        turns: result.turns,
        durationMs,
        usage: result.usage,
        summary,
      });
      return result.output;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const message = error instanceof Error ? error.message : String(error);
      summaries.set(agentId, {
        agentId,
        model,
        status: 'failed',
        turns: error instanceof AgentError ? error.turns : 0,
        durationMs,
        usage: error instanceof AgentError ? error.usage : emptyUsage(),
        note: message,
      });
      emit({ type: 'agent.failed', agentId, error: message, durationMs });
      throw error;
    }
  }
}
