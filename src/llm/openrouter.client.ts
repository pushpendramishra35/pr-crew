import type { ChatCallContext, ChatClient, ChatRequest, ChatResponse } from './chat-client.js';

export class OpenRouterError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'OpenRouterError';
  }
}

export interface OpenRouterOptions {
  apiKey: string;
  baseUrl: string;
  appUrl?: string;
  appTitle?: string;
  timeoutMs: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const RETRYABLE_STATUS = new Set([408, 409, 429, 500, 502, 503, 504, 520, 522, 524, 529]);

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryAfterMs(headers: Headers): number | undefined {
  const value = headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(seconds * 1000, 30_000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, Math.min(date - Date.now(), 30_000));
}

/**
 * A minimal OpenRouter Chat Completions client built on fetch. One request
 * per agent turn (no streaming), so the assistant message comes back whole and
 * can be appended to the conversation unchanged.
 */
export class OpenRouterChatClient implements ChatClient {
  readonly provider = 'openrouter';
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(private readonly options: OpenRouterOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? abortableSleep;
  }

  async complete(request: ChatRequest, context: ChatCallContext): Promise<ChatResponse> {
    const maxRetries = this.options.maxRetries ?? 3;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.send(request, context.signal);
      } catch (error) {
        if (context.signal?.aborted) throw error;
        const retryable = error instanceof OpenRouterError ? error.retryable : true;
        if (!retryable || attempt >= maxRetries) throw error;
        const backoff = Math.min(8_000, 1_000 * 2 ** attempt) + Math.random() * 250;
        const wait = error instanceof OpenRouterError ? (error.retryAfterMs ?? backoff) : backoff;
        await this.sleep(wait, context.signal);
      }
    }
  }

  private async send(request: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options.apiKey}`,
      'Content-Type': 'application/json',
    };
    if (this.options.appUrl) headers['HTTP-Referer'] = this.options.appUrl;
    if (this.options.appTitle) headers['X-OpenRouter-Title'] = this.options.appTitle;

    const response = await this.fetchImpl(`${this.options.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });

    const raw = await response.text();
    let body: any;
    try {
      body = JSON.parse(raw);
    } catch {
      body = undefined;
    }

    if (!response.ok) {
      const detail = body?.error?.message ?? (raw.slice(0, 300) || response.statusText);
      throw new OpenRouterError(
        `OpenRouter ${response.status}: ${detail}`,
        response.status,
        RETRYABLE_STATUS.has(response.status),
        retryAfterMs(response.headers),
      );
    }
    if (body?.error) {
      const code = Number(body.error.code);
      throw new OpenRouterError(
        `OpenRouter error: ${body.error.message ?? 'unknown error'}`,
        Number.isFinite(code) ? code : undefined,
        Number.isFinite(code) ? RETRYABLE_STATUS.has(code) : true,
      );
    }
    const choice = body?.choices?.[0];
    if (!choice?.message) {
      throw new OpenRouterError('OpenRouter returned no message', undefined, true);
    }
    if (choice.error) {
      throw new OpenRouterError(`Model error: ${choice.error.message}`, undefined, true);
    }
    return body as ChatResponse;
  }
}
