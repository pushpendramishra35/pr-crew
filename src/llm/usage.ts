import type { ChatUsage } from './chat-client.js';

export interface Usage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  /** USD as reported by OpenRouter; null when the provider reported no cost (demo mode). */
  costUsd: number | null;
}

export function emptyUsage(): Usage {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cachedTokens: 0,
    costUsd: null,
  };
}

/** Adds one API response's usage block to a running total (in place). */
export function addChatUsage(total: Usage, usage: ChatUsage | undefined): Usage {
  total.calls += 1;
  if (!usage) return total;
  total.inputTokens += usage.prompt_tokens ?? 0;
  total.outputTokens += usage.completion_tokens ?? 0;
  total.reasoningTokens += usage.completion_tokens_details?.reasoning_tokens ?? 0;
  total.cachedTokens += usage.prompt_tokens_details?.cached_tokens ?? 0;
  if (typeof usage.cost === 'number') total.costUsd = (total.costUsd ?? 0) + usage.cost;
  return total;
}

/** Sums several usage totals into a new one. */
export function sumUsage(items: Usage[]): Usage {
  const total = emptyUsage();
  for (const item of items) {
    total.calls += item.calls;
    total.inputTokens += item.inputTokens;
    total.outputTokens += item.outputTokens;
    total.reasoningTokens += item.reasoningTokens;
    total.cachedTokens += item.cachedTokens;
    if (item.costUsd !== null) total.costUsd = (total.costUsd ?? 0) + item.costUsd;
  }
  return total;
}
