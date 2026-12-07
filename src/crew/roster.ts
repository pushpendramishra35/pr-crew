import type { AgentId } from '../config/crew.config.js';
import type { ReasoningEffort } from '../llm/chat-client.js';

export type Stage = 'triage' | 'specialists' | 'verify' | 'write-up';

export interface AgentProfile {
  id: AgentId;
  name: string;
  stage: Stage;
  /** Short label used on the agent card and in finding IDs. */
  tag: string;
  blurb: string;
  effort: ReasoningEffort;
  maxTurns: number;
}

export const ROSTER: Record<AgentId, AgentProfile> = {
  triage: {
    id: 'triage',
    name: 'Triage',
    stage: 'triage',
    tag: 'TRI',
    blurb: 'Reads the whole PR and decides which specialists to send in.',
    effort: 'low',
    maxTurns: 3,
  },
  security: {
    id: 'security',
    name: 'Security',
    stage: 'specialists',
    tag: 'SEC',
    blurb: 'Injection, auth, secrets, file handling, unsafe input.',
    effort: 'medium',
    maxTurns: 6,
  },
  correctness: {
    id: 'correctness',
    name: 'Correctness',
    stage: 'specialists',
    tag: 'BUG',
    blurb: 'Logic errors, async mistakes, edge cases, broken contracts.',
    effort: 'medium',
    maxTurns: 6,
  },
  performance: {
    id: 'performance',
    name: 'Performance',
    stage: 'specialists',
    tag: 'PERF',
    blurb: 'N+1 queries, unbounded work and memory, hot-path costs.',
    effort: 'medium',
    maxTurns: 6,
  },
  maintainability: {
    id: 'maintainability',
    name: 'Maintainability',
    stage: 'specialists',
    tag: 'MAINT',
    blurb: 'Tests, dead code, naming, config and API hygiene.',
    effort: 'medium',
    maxTurns: 6,
  },
  verifier: {
    id: 'verifier',
    name: 'Verifier',
    stage: 'verify',
    tag: 'VER',
    blurb: 'Tries to disprove every finding. Drops false positives, merges duplicates.',
    effort: 'high',
    maxTurns: 8,
  },
  lead: {
    id: 'lead',
    name: 'Lead reviewer',
    stage: 'write-up',
    tag: 'LEAD',
    blurb: 'Writes the verdict and the comment you would post on the PR.',
    effort: 'medium',
    maxTurns: 3,
  },
};
