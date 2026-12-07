import { loadCrewConfig, type AgentId } from '../config/crew.config.js';
import { DEMO_SCRIPT } from '../demo/demo-script.js';
import { loadSamplePr } from '../demo/sample-pr.js';
import { AgentRunner } from '../llm/agent-runner.service.js';
import type { ChatCallContext, ChatClient, ChatRequest } from '../llm/chat-client.js';
import { ScriptedChatClient } from '../llm/scripted.client.js';
import { CrewService } from './crew.service.js';
import type { CrewEventBody } from './types.js';

/** Replays the demo script, except for the agents told to fail. */
class FlakyChat implements ChatClient {
  readonly provider = 'flaky';
  private readonly inner = new ScriptedChatClient(DEMO_SCRIPT, 0);

  constructor(private readonly failing: AgentId[]) {}

  complete(request: ChatRequest, context: ChatCallContext) {
    if (this.failing.includes(context.agentId as AgentId)) {
      return Promise.reject(new Error(`${context.agentId} is down`));
    }
    return this.inner.complete(request, context);
  }
}

function crew(chat: ChatClient) {
  return new CrewService(new AgentRunner(chat), loadCrewConfig({}));
}

async function run(chat: ChatClient, signal?: AbortSignal) {
  const events: CrewEventBody[] = [];
  const outcome = await crew(chat).review(await loadSamplePr(), (e) => events.push(e), signal);
  return { outcome, events };
}

describe('CrewService on the sample PR', () => {
  it('runs every stage and produces a review', async () => {
    const { outcome, events } = await run(new ScriptedChatClient(DEMO_SCRIPT, 0));

    expect(outcome.review.verdict).toBe('request_changes');
    expect(outcome.findings).toHaveLength(11);
    expect(outcome.findings[0].id).toBe('SEC-1');
    expect(outcome.warnings).toEqual([]);
    expect(outcome.agents.map((a) => [a.agentId, a.status])).toEqual([
      ['triage', 'done'],
      ['security', 'done'],
      ['correctness', 'done'],
      ['performance', 'done'],
      ['maintainability', 'done'],
      ['verifier', 'done'],
      ['lead', 'done'],
    ]);

    const dropped = Object.fromEntries(outcome.filtered.map((f) => [f.id, f.verdict]));
    expect(dropped).toEqual({
      'SEC-4': 'rejected',
      'PERF-4': 'rejected',
      'BUG-3': 'duplicate',
      'MAINT-3': 'duplicate',
    });

    expect(outcome.markdown).toContain('### PR Crew review: Request changes');
    expect(outcome.pr).toMatchObject({ repo: 'acme/api', number: 42 });

    const started = events.filter((e) => e.type === 'agent.started').map((e) => e.agentId);
    expect(events[0].type).toBe('pr.loaded');
    expect(started[0]).toBe('triage');
    expect(started.slice(-2)).toEqual(['verifier', 'lead']);
    expect(events.some((e) => e.type === 'agent.tool' && e.tool === 'read_file' && e.ok)).toBe(
      true,
    );
  });

  it('carries on when a specialist and the verifier fail', async () => {
    const { outcome, events } = await run(new FlakyChat(['performance', 'verifier']));

    expect(outcome.warnings).toEqual([
      'The performance agent failed, so that area was not reviewed.',
      'Verification failed, so findings are shown unverified.',
    ]);
    expect(outcome.findings.every((f) => f.verdict === 'unverified')).toBe(true);
    expect(outcome.findings.some((f) => f.raisedBy === 'performance')).toBe(false);
    expect(outcome.agents.find((a) => a.agentId === 'performance')?.status).toBe('failed');
    expect(events.filter((e) => e.type === 'agent.failed')).toHaveLength(2);
  });

  it('falls back when triage and the lead reviewer fail', async () => {
    const { outcome } = await run(new FlakyChat(['triage', 'lead']));

    expect(outcome.plan.assignments).toHaveLength(4);
    expect(outcome.review.summary).toMatch(/lead reviewer was unavailable/);
    expect(outcome.review.verdict).toBe('request_changes');
    expect(outcome.warnings).toHaveLength(2);
  });

  it('stops when the run is cancelled', async () => {
    const controller = new AbortController();
    controller.abort(new Error('Cancelled'));
    await expect(run(new ScriptedChatClient(DEMO_SCRIPT, 0), controller.signal)).rejects.toThrow(
      'Cancelled',
    );
  });

  it('refuses a diff with no file changes', async () => {
    const source = { kind: 'diff' as const, title: 'x', description: '', diff: 'nothing here' };
    await expect(
      crew(new ScriptedChatClient(DEMO_SCRIPT, 0)).review(source, () => {}),
    ).rejects.toThrow(/no file changes/);
  });
});
