import type { ChatRequest } from './chat-client.js';
import { OpenRouterChatClient, OpenRouterError } from './openrouter.client.js';

const request: ChatRequest = {
  model: 'anthropic/claude-opus-5.5',
  messages: [{ role: 'user', content: 'hi' }],
};
const context = { agentId: 'triage' as const, turn: 1 };

const ok = () =>
  Response.json({
    id: 'gen-1',
    model: 'anthropic/claude-opus-5.5',
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'hello' } }],
    usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6, cost: 0.0001 },
  });

function client(responses: Array<() => Response | Promise<Response>>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const waits: number[] = [];
  const instance = new OpenRouterChatClient({
    apiKey: 'sk-or-test',
    baseUrl: 'https://openrouter.ai/api/v1',
    appUrl: 'https://github.com/someone/pr-crew',
    appTitle: 'PR Crew',
    timeoutMs: 5_000,
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const next = responses.shift();
      if (!next) throw new Error('unexpected request');
      return next();
    }) as typeof fetch,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  return { instance, calls, waits };
}

describe('OpenRouterChatClient', () => {
  it('posts to chat/completions with attribution headers', async () => {
    const { instance, calls } = client([ok]);
    const response = await instance.complete(request, context);

    expect(response.choices[0].message.content).toBe('hello');
    expect(calls[0].url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(calls[0].init.headers).toMatchObject({
      Authorization: 'Bearer sk-or-test',
      'HTTP-Referer': 'https://github.com/someone/pr-crew',
      'X-OpenRouter-Title': 'PR Crew',
    });
    expect(JSON.parse(calls[0].init.body as string)).toEqual(request);
  });

  it('retries rate limits, honouring retry-after', async () => {
    const { instance, calls, waits } = client([
      () =>
        Response.json(
          { error: { message: 'slow down' } },
          { status: 429, headers: { 'retry-after': '2' } },
        ),
      ok,
    ]);
    await instance.complete(request, context);

    expect(calls).toHaveLength(2);
    expect(waits).toEqual([2_000]);
  });

  it('retries 5xx and network errors with backoff', async () => {
    const { instance, calls, waits } = client([
      () => new Response('bad gateway', { status: 502 }),
      () => Promise.reject(new TypeError('fetch failed')),
      ok,
    ]);
    await instance.complete(request, context);

    expect(calls).toHaveLength(3);
    expect(waits).toHaveLength(2);
    expect(waits[1]).toBeGreaterThan(waits[0]);
  });

  it('does not retry client errors', async () => {
    const { instance, calls } = client([
      () => Response.json({ error: { code: 400, message: 'model not found' } }, { status: 400 }),
    ]);
    const error = await instance.complete(request, context).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OpenRouterError);
    expect((error as OpenRouterError).status).toBe(400);
    expect((error as Error).message).toBe('OpenRouter 400: model not found');
    expect(calls).toHaveLength(1);
  });

  it('gives up after maxRetries', async () => {
    const failing = () => new Response('', { status: 503 });
    const { instance, calls } = client([failing, failing, failing, failing, failing]);
    await expect(instance.complete(request, context)).rejects.toThrow('OpenRouter 503');
    expect(calls).toHaveLength(4);
  });

  it('treats an error inside a 200 response as a failure', async () => {
    const { instance } = client([
      () => Response.json({ error: { code: 400, message: 'context too long' } }),
    ]);
    await expect(instance.complete(request, context)).rejects.toThrow('context too long');
  });

  it('retries a mid-generation provider error', async () => {
    const { instance, calls } = client([
      () =>
        Response.json({
          choices: [
            {
              finish_reason: 'error',
              message: { role: 'assistant', content: '' },
              error: { code: 502, message: 'upstream died' },
            },
          ],
        }),
      ok,
    ]);
    await instance.complete(request, context);
    expect(calls).toHaveLength(2);
  });
});
