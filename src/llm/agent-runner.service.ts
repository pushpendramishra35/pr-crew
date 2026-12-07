import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import {
  CHAT_CLIENT,
  type AssistantMessage,
  type ChatClient,
  type ChatMessage,
  type ReasoningEffort,
  type ToolMessage,
} from './chat-client.js';
import { toToolDefinition, type AgentTool } from './tool.js';
import { addChatUsage, emptyUsage, type Usage } from './usage.js';

export interface ToolCallEvent {
  tool: string;
  /** Short human-readable rendering of the arguments, for logs and the UI. */
  args: string;
  ok: boolean;
  /** First line(s) of the result or the error message. */
  detail: string;
}

export interface AgentHooks {
  onReasoning?(text: string): void;
  onToolCall?(event: ToolCallEvent): void;
}

/** Everything one agent needs for one job. */
export interface AgentSpec<T> {
  agentId: string;
  model: string;
  system: string;
  prompt: string;
  /** Tools the agent may call to investigate. */
  tools: AgentTool[];
  /** The tool the agent calls to hand in its final, schema-checked answer. */
  submit: { name: string; description: string; schema: z.ZodType<T> };
  effort: ReasoningEffort;
  maxTurns: number;
  maxTokens?: number;
  signal?: AbortSignal;
  hooks?: AgentHooks;
}

export interface AgentResult<T> {
  output: T;
  usage: Usage;
  turns: number;
  /** The model that actually answered (OpenRouter may route to a fallback). */
  model: string;
}

export class AgentError extends Error {
  constructor(
    message: string,
    readonly usage: Usage,
    readonly turns: number,
  ) {
    super(message);
    this.name = 'AgentError';
  }
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function parseArguments<T>(raw: string, schema: z.ZodType<T>): Parsed<T> {
  let json: unknown;
  try {
    json = raw.trim() === '' ? {} : JSON.parse(raw);
  } catch {
    return { ok: false, error: 'arguments are not valid JSON' };
  }
  const result = schema.safeParse(json);
  if (result.success) return { ok: true, value: result.data };
  const issues = result.error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
  return { ok: false, error: `arguments do not match the schema (${issues})` };
}

/** Some models answer with JSON in plain text instead of calling the submit tool. */
function parseTextAnswer<T>(content: string | null, schema: z.ZodType<T>): T | undefined {
  if (!content) return undefined;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(content);
  const candidate = (fenced?.[1] ?? content).trim();
  if (!candidate.startsWith('{')) return undefined;
  const parsed = parseArguments(candidate, schema);
  return parsed.ok ? parsed.value : undefined;
}

function reasoningText(message: AssistantMessage): string {
  if (typeof message.reasoning === 'string' && message.reasoning.trim()) {
    return message.reasoning.trim();
  }
  const parts = (message.reasoning_details ?? [])
    .map((detail) => detail.summary ?? detail.text ?? '')
    .filter((part) => part.trim().length > 0);
  return parts.join('\n').trim();
}

function oneLine(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function describeArgs(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  return oneLine(
    Object.entries(input as Record<string, unknown>)
      .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(' '),
    120,
  );
}

function toolResult(id: string, content: string): ToolMessage {
  return { role: 'tool', tool_call_id: id, content };
}

/**
 * Runs one agent: a tool-calling loop over the chat client that ends when the
 * agent calls its submit tool with arguments that pass the schema. The loop is
 * provider-neutral; anything that implements ChatClient can drive it.
 */
@Injectable()
export class AgentRunner {
  constructor(@Inject(CHAT_CLIENT) private readonly chat: ChatClient) {}

  get provider(): string {
    return this.chat.provider;
  }

  async run<T>(spec: AgentSpec<T>): Promise<AgentResult<T>> {
    const tools = new Map(spec.tools.map((tool) => [tool.name, tool]));
    const submitDefinition = toToolDefinition(spec.submit);
    const allDefinitions = [...spec.tools.map(toToolDefinition), submitDefinition];
    const messages: ChatMessage[] = [
      { role: 'system', content: spec.system },
      { role: 'user', content: spec.prompt },
    ];
    const usage = emptyUsage();

    for (let turn = 1; turn <= spec.maxTurns; turn++) {
      spec.signal?.throwIfAborted();
      const finalTurn = turn === spec.maxTurns;
      if (finalTurn && turn > 1) {
        messages.push({
          role: 'user',
          content: `This is your last turn. Call ${spec.submit.name} now with your best final answer.`,
        });
      }

      let response;
      try {
        response = await this.chat.complete(
          {
            model: spec.model,
            messages,
            // On the last turn only the submit tool is offered, so the agent can't wander off.
            tools: finalTurn ? [submitDefinition] : allDefinitions,
            reasoning: { effort: spec.effort },
            max_tokens: spec.maxTokens ?? 16_000,
          },
          { agentId: spec.agentId, turn, signal: spec.signal },
        );
      } catch (error) {
        if (error instanceof Error) {
          throw new AgentError(error.message, usage, turn - 1);
        }
        throw error;
      }
      addChatUsage(usage, response.usage);
      const answeredBy = response.model || spec.model;

      // Keep the assistant message exactly as returned: reasoning models need
      // their reasoning_details back on the next turn to continue a tool loop.
      const message = response.choices[0].message;
      messages.push(message);

      const reasoning = reasoningText(message);
      if (reasoning) spec.hooks?.onReasoning?.(reasoning);

      const calls = message.tool_calls ?? [];
      if (calls.length === 0) {
        const answer = parseTextAnswer(message.content, spec.submit.schema);
        if (answer !== undefined) {
          return { output: answer, usage, turns: turn, model: answeredBy };
        }
        messages.push({
          role: 'user',
          content: `Call the ${spec.submit.name} tool with your final answer. Do not answer in plain text.`,
        });
        continue;
      }

      for (const call of calls) {
        const name = call.function.name;

        if (name === spec.submit.name) {
          const parsed = parseArguments(call.function.arguments, spec.submit.schema);
          if (parsed.ok) {
            return { output: parsed.value, usage, turns: turn, model: answeredBy };
          }
          spec.hooks?.onToolCall?.({ tool: name, args: '', ok: false, detail: parsed.error });
          messages.push(
            toolResult(call.id, `Error: ${parsed.error}. Fix it and call ${name} again.`),
          );
          continue;
        }

        const tool = tools.get(name);
        if (!tool) {
          const available = [...tools.keys(), spec.submit.name].join(', ');
          messages.push(
            toolResult(call.id, `Error: unknown tool "${name}". Use one of: ${available}.`),
          );
          continue;
        }

        const parsed = parseArguments(call.function.arguments, tool.schema);
        if (!parsed.ok) {
          spec.hooks?.onToolCall?.({ tool: name, args: '', ok: false, detail: parsed.error });
          messages.push(toolResult(call.id, `Error: ${parsed.error}.`));
          continue;
        }

        try {
          const output = await tool.run(parsed.value);
          spec.hooks?.onToolCall?.({
            tool: name,
            args: describeArgs(parsed.value),
            ok: true,
            detail: oneLine(output.split('\n')[0] ?? '', 140),
          });
          messages.push(toolResult(call.id, output));
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          spec.hooks?.onToolCall?.({
            tool: name,
            args: describeArgs(parsed.value),
            ok: false,
            detail,
          });
          messages.push(toolResult(call.id, `Error: ${detail}`));
        }
      }
    }

    throw new AgentError(
      `${spec.agentId} did not submit a valid answer within ${spec.maxTurns} turns`,
      usage,
      spec.maxTurns,
    );
  }
}
