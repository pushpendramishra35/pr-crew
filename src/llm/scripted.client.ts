import type {
  AssistantMessage,
  ChatCallContext,
  ChatClient,
  ChatRequest,
  ChatResponse,
} from './chat-client.js';

/** One recorded model turn: optional reasoning, plus the tool calls it made. */
export interface ScriptedTurn {
  reasoning?: string;
  content?: string;
  calls?: Array<{ name: string; args: unknown }>;
  /** Simulated latency for this turn, before the speed multiplier. */
  latencyMs?: number;
}

/** Recorded turns, keyed by agent id, in turn order. */
export type ChatScript = Record<string, ScriptedTurn[]>;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/**
 * Demo-mode chat client. It replays recorded model turns instead of calling an
 * API, so the real agent loop, tools and orchestration run end to end without
 * a key. Token counts are rough estimates (4 characters per token) and cost is
 * reported as unknown.
 */
export class ScriptedChatClient implements ChatClient {
  readonly provider = 'demo';

  constructor(
    private readonly script: ChatScript,
    private readonly speed = 1,
  ) {}

  async complete(request: ChatRequest, context: ChatCallContext): Promise<ChatResponse> {
    const turn = this.script[context.agentId]?.[context.turn - 1];
    if (!turn) {
      throw new Error(
        `The demo script has no turn ${context.turn} for agent "${context.agentId}". ` +
          'Demo mode can only replay the bundled sample PR.',
      );
    }
    await sleep((turn.latencyMs ?? 1_500) * this.speed, context.signal);

    const message: AssistantMessage = {
      role: 'assistant',
      content: turn.content ?? null,
      reasoning: turn.reasoning ?? null,
    };
    if (turn.calls?.length) {
      message.tool_calls = turn.calls.map((call, index) => ({
        id: `call_${context.agentId}_${context.turn}_${index}`,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args) },
      }));
    }

    const promptChars = JSON.stringify(request.messages).length;
    const outputChars = JSON.stringify(message).length;
    return {
      id: `demo-${context.agentId}-${context.turn}`,
      model: request.model,
      choices: [{ finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }],
      usage: {
        prompt_tokens: Math.round(promptChars / 4),
        completion_tokens: Math.round(outputChars / 4),
      },
    };
  }
}
