import { z } from 'zod';
import { AgentError, AgentRunner, type AgentSpec } from './agent-runner.service.js';
import type {
  AssistantMessage,
  ChatCallContext,
  ChatClient,
  ChatRequest,
  ChatResponse,
} from './chat-client.js';
import { defineTool } from './tool.js';

type Reply = Partial<AssistantMessage> & { calls?: Array<[string, unknown]> };

/** Answers each turn from a list and records every request it gets. */
class FakeChat implements ChatClient {
  readonly provider = 'fake';
  readonly requests: ChatRequest[] = [];

  constructor(private readonly replies: Reply[]) {}

  async complete(request: ChatRequest, context: ChatCallContext): Promise<ChatResponse> {
    this.requests.push(structuredClone(request));
    const reply = this.replies[context.turn - 1];
    if (!reply) throw new Error(`no reply for turn ${context.turn}`);
    const { calls, ...rest } = reply;
    const message: AssistantMessage = { role: 'assistant', content: null, ...rest };
    if (calls) {
      message.tool_calls = calls.map(([name, args], i) => ({
        id: `c${context.turn}_${i}`,
        type: 'function',
        function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
      }));
    }
    return {
      id: `r${context.turn}`,
      model: 'fake/model-1',
      choices: [{ finish_reason: 'stop', message }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.001 },
    };
  }
}

const answerSchema = z.object({ verdict: z.enum(['yes', 'no']), reason: z.string() });

const lookup = defineTool({
  name: 'lookup',
  description: 'Look something up',
  schema: z.object({ key: z.string() }),
  run: async ({ key }) => {
    if (key === 'boom') throw new Error('lookup exploded');
    return `value of ${key}`;
  },
});

function spec(overrides: Partial<AgentSpec<z.infer<typeof answerSchema>>> = {}) {
  return {
    agentId: 'security' as const,
    model: 'fake/model',
    system: 'You are a test agent.',
    prompt: 'Decide.',
    tools: [lookup],
    submit: { name: 'submit_answer', description: 'Submit', schema: answerSchema },
    effort: 'low' as const,
    maxTurns: 4,
    ...overrides,
  };
}

describe('AgentRunner', () => {
  it('runs tools and returns the submitted answer', async () => {
    const chat = new FakeChat([
      { reasoning: 'Need the value first.', calls: [['lookup', { key: 'a' }]] },
      { calls: [['submit_answer', { verdict: 'yes', reason: 'looks fine' }]] },
    ]);
    const toolCalls: unknown[] = [];
    const reasoning: string[] = [];

    const result = await new AgentRunner(chat).run(
      spec({
        hooks: { onToolCall: (c) => toolCalls.push(c), onReasoning: (t) => reasoning.push(t) },
      }),
    );

    expect(result.output).toEqual({ verdict: 'yes', reason: 'looks fine' });
    expect(result.turns).toBe(2);
    expect(result.model).toBe('fake/model-1');
    expect(result.usage).toMatchObject({ calls: 2, inputTokens: 200, outputTokens: 40 });
    expect(result.usage.costUsd).toBeCloseTo(0.002);
    expect(reasoning).toEqual(['Need the value first.']);
    expect(toolCalls).toEqual([{ tool: 'lookup', args: 'key=a', ok: true, detail: 'value of a' }]);

    const second = chat.requests[1].messages;
    expect(second.at(-1)).toEqual({ role: 'tool', tool_call_id: 'c1_0', content: 'value of a' });
  });

  it('sends the assistant message back unchanged, reasoning details included', async () => {
    const details = [
      { type: 'reasoning.encrypted', data: 'opaque', id: 'r1', format: 'x', index: 0 },
    ];
    const chat = new FakeChat([
      { reasoning_details: details, calls: [['lookup', { key: 'a' }]] },
      { calls: [['submit_answer', { verdict: 'no', reason: 'r' }]] },
    ]);
    await new AgentRunner(chat).run(spec());

    const echoed = chat.requests[1].messages[2] as AssistantMessage;
    expect(echoed.role).toBe('assistant');
    expect(echoed.reasoning_details).toEqual(details);
  });

  it('asks again when the submitted answer does not match the schema', async () => {
    const chat = new FakeChat([
      { calls: [['submit_answer', { verdict: 'maybe' }]] },
      { calls: [['submit_answer', { verdict: 'no', reason: 'fixed' }]] },
    ]);
    const result = await new AgentRunner(chat).run(spec());

    expect(result.output.reason).toBe('fixed');
    const feedback = chat.requests[1].messages.at(-1);
    expect(feedback).toMatchObject({ role: 'tool', tool_call_id: 'c1_0' });
    expect(String(feedback?.content)).toMatch(/do not match the schema.*verdict/);
  });

  it('nudges a model that answers in prose', async () => {
    const chat = new FakeChat([
      { content: 'I think it is fine.' },
      { calls: [['submit_answer', { verdict: 'yes', reason: 'ok' }]] },
    ]);
    await new AgentRunner(chat).run(spec());

    expect(chat.requests[1].messages.at(-1)).toMatchObject({
      role: 'user',
      content: expect.stringContaining('Call the submit_answer tool'),
    });
  });

  it('accepts a JSON answer written as text', async () => {
    const chat = new FakeChat([
      { content: 'Here you go:\n```json\n{"verdict":"no","reason":"from text"}\n```' },
    ]);
    const result = await new AgentRunner(chat).run(spec());
    expect(result.output).toEqual({ verdict: 'no', reason: 'from text' });
  });

  it('reports bad tool calls back to the model instead of failing', async () => {
    const chat = new FakeChat([
      {
        calls: [
          ['nope', {}],
          ['lookup', '{not json'],
          ['lookup', { key: 'boom' }],
        ],
      },
      { calls: [['submit_answer', { verdict: 'yes', reason: 'ok' }]] },
    ]);
    await new AgentRunner(chat).run(spec());

    const results = chat.requests[1].messages.slice(-3).map((m) => String(m.content));
    expect(results[0]).toMatch(/unknown tool "nope"\. Use one of: lookup, submit_answer/);
    expect(results[1]).toMatch(/not valid JSON/);
    expect(results[2]).toBe('Error: lookup exploded');
  });

  it('offers only the submit tool on the last turn', async () => {
    const chat = new FakeChat([
      { calls: [['lookup', { key: 'a' }]] },
      { calls: [['submit_answer', { verdict: 'yes', reason: 'ok' }]] },
    ]);
    await new AgentRunner(chat).run(spec({ maxTurns: 2 }));

    expect(chat.requests[0].tools?.map((t) => t.function.name)).toEqual([
      'lookup',
      'submit_answer',
    ]);
    expect(chat.requests[1].tools?.map((t) => t.function.name)).toEqual(['submit_answer']);
    expect(chat.requests[1].messages.at(-1)?.content).toMatch(/last turn/);
  });

  it('gives up after maxTurns with the usage so far', async () => {
    const chat = new FakeChat([{ content: 'hmm' }, { content: 'hmm' }]);
    const error = await new AgentRunner(chat).run(spec({ maxTurns: 2 })).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AgentError);
    expect((error as AgentError).turns).toBe(2);
    expect((error as AgentError).usage.calls).toBe(2);
  });

  it('wraps client errors in an AgentError', async () => {
    const chat = new FakeChat([]);
    await expect(new AgentRunner(chat).run(spec())).rejects.toBeInstanceOf(AgentError);
  });

  it('stops before calling the model when the signal is aborted', async () => {
    const chat = new FakeChat([{ content: 'x' }]);
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await expect(new AgentRunner(chat).run(spec({ signal: controller.signal }))).rejects.toThrow(
      'stop',
    );
    expect(chat.requests).toHaveLength(0);
  });
});
