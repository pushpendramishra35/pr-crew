import {
  BadGatewayException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { crewConfig, type CrewConfig } from '../config/crew.config.js';
import type { ReviewSource } from '../crew/review-source.js';

export interface PullRequestRef {
  owner: string;
  repo: string;
  number: number;
}

const PR_URL =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/pull\/(\d{1,9})(?:[/?#].*)?$/;

/** Parses https://github.com/{owner}/{repo}/pull/{number}[/files|...]. */
export function parsePullRequestUrl(input: string): PullRequestRef | null {
  const match = PR_URL.exec(input.trim());
  if (!match) return null;
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

/** Loads pull requests from the GitHub REST API (public repos work without a token). */
@Injectable()
export class GithubService {
  private fetchImpl: typeof fetch = (...args) => fetch(...args);

  constructor(@Inject(crewConfig.KEY) private readonly config: CrewConfig) {}

  /** For tests: swap the fetch implementation. */
  useFetch(fetchImpl: typeof fetch): this {
    this.fetchImpl = fetchImpl;
    return this;
  }

  async loadPullRequest(ref: PullRequestRef): Promise<ReviewSource> {
    const api = `https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`;
    const meta = (await this.request(api, 'application/vnd.github+json', ref).then((r) =>
      r.json(),
    )) as any;
    const diff = await this.request(api, 'application/vnd.github.diff', ref).then((r) => r.text());

    const headRepo: string = meta.head?.repo?.full_name ?? `${ref.owner}/${ref.repo}`;
    const headSha: string = meta.head?.sha;
    return {
      kind: 'github',
      title: meta.title ?? `PR #${ref.number}`,
      description: meta.body ?? '',
      url: meta.html_url,
      repo: `${ref.owner}/${ref.repo}`,
      number: ref.number,
      author: meta.user?.login,
      baseRef: meta.base?.ref,
      headRef: meta.head?.ref,
      diff,
      readFile: headSha ? (path) => this.readFileAt(headRepo, headSha, path) : undefined,
    };
  }

  private headers(accept: string): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': 'pr-crew',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (this.config.githubToken) headers.Authorization = `Bearer ${this.config.githubToken}`;
    return headers;
  }

  private async request(url: string, accept: string, ref: PullRequestRef): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: this.headers(accept),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw new BadGatewayException(`Could not reach GitHub: ${(error as Error).message}`);
    }
    if (response.ok) return response;

    const label = `${ref.owner}/${ref.repo}#${ref.number}`;
    if (response.status === 404) {
      throw new NotFoundException(
        `Pull request ${label} was not found. Private repositories need GITHUB_TOKEN.`,
      );
    }
    if (response.status === 403 || response.status === 429) {
      throw new HttpException(
        'GitHub rate limit reached. Set GITHUB_TOKEN to raise the limit, or try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (response.status === 406 || response.status === 422) {
      throw new HttpException(
        `GitHub could not produce a diff for ${label} (it may be too large).`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    throw new BadGatewayException(`GitHub returned ${response.status} for ${label}.`);
  }

  /** Reads a file at a commit: raw.githubusercontent.com without a token, the contents API with one. */
  private async readFileAt(repo: string, sha: string, path: string): Promise<string | null> {
    const url = this.config.githubToken
      ? `https://api.github.com/repos/${repo}/contents/${encodePath(path)}?ref=${sha}`
      : `https://raw.githubusercontent.com/${repo}/${sha}/${encodePath(path)}`;
    const response = await this.fetchImpl(url, {
      headers: this.headers('application/vnd.github.raw'),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub returned ${response.status} for ${path}`);
    return response.text();
  }
}
