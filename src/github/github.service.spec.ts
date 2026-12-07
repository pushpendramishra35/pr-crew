import { HttpStatus } from '@nestjs/common';
import { loadCrewConfig } from '../config/crew.config.js';
import { GithubService, parsePullRequestUrl } from './github.service.js';

describe('parsePullRequestUrl', () => {
  it.each([
    ['https://github.com/nestjs/nest/pull/123', { owner: 'nestjs', repo: 'nest', number: 123 }],
    ['https://github.com/a-b/c.d_e/pull/7/files', { owner: 'a-b', repo: 'c.d_e', number: 7 }],
    ['  http://www.github.com/x/y/pull/1#discussion  ', { owner: 'x', repo: 'y', number: 1 }],
  ])('parses %s', (url, expected) => {
    expect(parsePullRequestUrl(url)).toEqual(expected);
  });

  it.each([
    'https://github.com/nestjs/nest/issues/123',
    'https://gitlab.com/x/y/pull/1',
    'https://github.com.evil.dev/x/y/pull/1',
    'github.com/x/y/pull/1',
    'not a url',
  ])('rejects %s', (url) => {
    expect(parsePullRequestUrl(url)).toBeNull();
  });
});

function fakeGithub(routes: Record<string, () => Response>) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string>;
    calls.push({ url, headers });
    const key = `${url} ${headers.Accept}`;
    const route = Object.entries(routes).find(([pattern]) => key.startsWith(pattern));
    return route ? route[1]() : new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const API = 'https://api.github.com/repos/acme/api/pulls/42';
const META = {
  title: 'Add search',
  body: 'Adds a search endpoint.',
  html_url: 'https://github.com/acme/api/pull/42',
  user: { login: 'jordan' },
  base: { ref: 'main' },
  head: { ref: 'feature/search', sha: 'abc123', repo: { full_name: 'jordan/api' } },
};

describe('GithubService', () => {
  const ref = { owner: 'acme', repo: 'api', number: 42 };

  it('loads the PR metadata and diff', async () => {
    const { fetchImpl, calls } = fakeGithub({
      [`${API} application/vnd.github+json`]: () => Response.json(META),
      [`${API} application/vnd.github.diff`]: () => new Response('diff --git a/x b/x\n'),
    });
    const github = new GithubService(loadCrewConfig({})).useFetch(fetchImpl);

    const source = await github.loadPullRequest(ref);

    expect(source).toMatchObject({
      kind: 'github',
      title: 'Add search',
      repo: 'acme/api',
      number: 42,
      author: 'jordan',
      baseRef: 'main',
      headRef: 'feature/search',
      diff: 'diff --git a/x b/x\n',
    });
    expect(calls[0].headers.Authorization).toBeUndefined();
  });

  it('reads files from the head commit of the fork', async () => {
    const { fetchImpl, calls } = fakeGithub({
      [`${API} application/vnd.github+json`]: () => Response.json(META),
      [`${API} application/vnd.github.diff`]: () => new Response(''),
      'https://raw.githubusercontent.com/jordan/api/abc123/src/a%20b.ts': () =>
        new Response('content'),
    });
    const github = new GithubService(loadCrewConfig({})).useFetch(fetchImpl);
    const source = await github.loadPullRequest(ref);

    await expect(source.readFile!('src/a b.ts')).resolves.toBe('content');
    await expect(source.readFile!('missing.ts')).resolves.toBeNull();
    expect(calls.at(-2)!.url).toBe(
      'https://raw.githubusercontent.com/jordan/api/abc123/src/a%20b.ts',
    );
  });

  it('sends GITHUB_TOKEN and uses the contents API when a token is set', async () => {
    const { fetchImpl, calls } = fakeGithub({
      [`${API} application/vnd.github+json`]: () => Response.json(META),
      [`${API} application/vnd.github.diff`]: () => new Response(''),
      'https://api.github.com/repos/jordan/api/contents/x.ts?ref=abc123': () => new Response('x'),
    });
    const github = new GithubService(loadCrewConfig({ GITHUB_TOKEN: 'ghp_test' })).useFetch(
      fetchImpl,
    );
    const source = await github.loadPullRequest(ref);
    await source.readFile!('x.ts');

    expect(calls.every((c) => c.headers.Authorization === 'Bearer ghp_test')).toBe(true);
    expect(calls.at(-1)!.headers.Accept).toBe('application/vnd.github.raw');
  });

  it.each([
    [404, HttpStatus.NOT_FOUND],
    [403, HttpStatus.TOO_MANY_REQUESTS],
    [422, HttpStatus.UNPROCESSABLE_ENTITY],
    [500, HttpStatus.BAD_GATEWAY],
  ])('maps GitHub %i to HTTP %i', async (status, expected) => {
    const github = new GithubService(loadCrewConfig({})).useFetch(
      (async () => new Response('{}', { status })) as typeof fetch,
    );
    await expect(github.loadPullRequest(ref)).rejects.toMatchObject({ status: expected });
  });

  it('reports network failures as a bad gateway', async () => {
    const github = new GithubService(loadCrewConfig({})).useFetch((async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch);
    await expect(github.loadPullRequest(ref)).rejects.toMatchObject({
      status: HttpStatus.BAD_GATEWAY,
    });
  });
});
