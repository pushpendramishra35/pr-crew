// Tiny in-process cache for hot read paths.
const store = new Map<string, unknown>();

export const cache = {
  get<T = unknown>(key: string): T | undefined {
    return store.get(key) as T | undefined;
  },
  set(key: string, value: unknown): void {
    store.set(key, value);
  },
};
