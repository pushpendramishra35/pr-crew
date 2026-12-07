/**
 * The small slice of the OpenAI-compatible Chat Completions shape that
 * OpenRouter speaks and the crew relies on. Assistant messages are kept as
 * returned (extra fields such as `reasoning_details` included) so they can be
 * sent back unchanged on the next turn.
 */

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface SystemMessage {
  role: 'system';
  content: string;
}

export interface UserMessage {
  role: 'user';
  content: string;
}

export interface AssistantMessage {
  role: 'assistant';
  content: string | null;
  tool_calls?: ToolCall[];
  /** Plain-text reasoning, when the model and provider expose it. */
  reasoning?: string | null;
  /** Structured reasoning blocks; must be passed back as-is across tool calls. */
  reasoning_details?: ReasoningDetail[];
  [extra: string]: unknown;
}

export interface ToolMessage {
  role: 'tool';
  tool_call_id: string;
  content: string;
}

export type ChatMessage = SystemMessage | UserMessage | AssistantMessage | ToolMessage;

export interface ReasoningDetail {
  type: string;
  text?: string;
  summary?: string;
  [extra: string]: unknown;
}

export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export type ReasoningEffort = 'low' | 'medium' | 'high';

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  reasoning?: { effort: ReasoningEffort };
  max_tokens?: number;
}

export interface ChatUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens?: number;
  /** Cost of the request in USD (OpenRouter credits). */
  cost?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
  completion_tokens_details?: { reasoning_tokens?: number } | null;
}

export interface ChatChoice {
  index?: number;
  finish_reason: string | null;
  message: AssistantMessage;
  error?: { message: string; code?: number | string };
}

export interface ChatResponse {
  id: string;
  model: string;
  choices: ChatChoice[];
  usage?: ChatUsage;
}

/** Which agent is calling, and on which turn of its loop. */
export interface ChatCallContext {
  agentId: string;
  turn: number;
  signal?: AbortSignal;
}

export interface ChatClient {
  /** Shown in the UI and logs, e.g. "openrouter" or "demo". */
  readonly provider: string;
  complete(request: ChatRequest, context: ChatCallContext): Promise<ChatResponse>;
}

/** Nest injection token for the active ChatClient. */
export const CHAT_CLIENT = Symbol('CHAT_CLIENT');
