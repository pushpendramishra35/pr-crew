import type { AgentId, CrewMode } from '../config/crew.config.js';
import type { FileStatus } from '../github/diff.js';
import type { Usage } from '../llm/usage.js';
import type { FinalReview, FindingDraft, Severity, TriagePlan } from './schemas.js';

export interface CandidateFinding extends FindingDraft {
  /** e.g. SEC-1, PERF-2 */
  id: string;
  raisedBy: AgentId;
}

export type FindingVerdict = 'confirmed' | 'rejected' | 'duplicate' | 'unverified';

export interface ReviewedFinding extends CandidateFinding {
  originalSeverity: Severity;
  verdict: FindingVerdict;
  verifierNote: string | null;
  duplicateOf: string | null;
  /** Duplicates that were folded into this finding. */
  mergedIds: string[];
  /** Other agents that independently raised the same problem. */
  alsoRaisedBy: AgentId[];
}

export interface PrSummary {
  kind: 'github' | 'diff' | 'sample';
  title: string;
  url: string | null;
  repo: string | null;
  number: number | null;
  author: string | null;
  baseRef: string | null;
  headRef: string | null;
  additions: number;
  deletions: number;
  files: Array<{ path: string; status: FileStatus; additions: number; deletions: number }>;
}

export interface AgentRunSummary {
  agentId: AgentId;
  model: string;
  status: 'done' | 'failed' | 'skipped';
  turns: number;
  durationMs: number;
  usage: Usage;
  note: string | null;
}

export interface ReviewOutcome {
  pr: PrSummary;
  plan: TriagePlan;
  review: FinalReview;
  /** Confirmed (or unverified) findings, in the lead reviewer's priority order. */
  findings: ReviewedFinding[];
  /** Rejected and duplicate findings, with the verifier's reasons. */
  filtered: ReviewedFinding[];
  agents: AgentRunSummary[];
  usage: Usage;
  durationMs: number;
  warnings: string[];
  /** Ready to paste as a PR comment. */
  markdown: string;
}

export interface ReviewResult extends ReviewOutcome {
  runId: string;
  mode: CrewMode;
  provider: string;
}

/** Progress events emitted by the crew while it works. */
export type CrewEventBody =
  | { type: 'pr.loaded'; pr: PrSummary }
  | { type: 'agent.started'; agentId: AgentId; model: string }
  | { type: 'agent.reasoning'; agentId: AgentId; text: string }
  | {
      type: 'agent.tool';
      agentId: AgentId;
      tool: string;
      args: string;
      ok: boolean;
      detail: string;
    }
  | {
      type: 'agent.completed';
      agentId: AgentId;
      model: string;
      turns: number;
      durationMs: number;
      usage: Usage;
      summary: string;
    }
  | { type: 'agent.failed'; agentId: AgentId; error: string; durationMs: number }
  | { type: 'agent.skipped'; agentId: AgentId; reason: string };

export type RunEventBody =
  | CrewEventBody
  | {
      type: 'run.started';
      mode: CrewMode;
      provider: string;
      source: string;
      models: Record<AgentId, string>;
    }
  | { type: 'run.completed'; result: ReviewResult }
  | { type: 'run.failed'; error: string };

export type RunEvent = RunEventBody & { runId: string; seq: number; at: string };
