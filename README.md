# PR Crew

A small team of LLM agents that reviews a pull request the way a team of people would. One agent reads the change and decides who needs to look at it, four specialists review in parallel, a verifier tries to prove each of their findings wrong, and a lead reviewer writes the verdict and a comment you can paste into the PR.

Built with NestJS. Every model call goes through [OpenRouter](https://openrouter.ai), so each agent can run on a different model.

![A finished review of the sample PR](docs/screenshot.png)

## Running it

You need Node 22 or newer.

```bash
git clone https://github.com/pushpendramishra35/pr-crew.git
cd pr-crew
npm install
npm run start:dev
```

Open http://localhost:3000.

Without an API key the app runs in **demo mode**. It replays a recorded review of a sample PR (`samples/acme-api-pr-42`) through the real pipeline: the same agent loop, the same tools reading the same files, the same verifier logic. Only the model responses are canned. It costs nothing, and you can watch the whole flow.

To review real pull requests, add an OpenRouter key:

```bash
cp .env.example .env
# then set OPENROUTER_API_KEY in .env
npm run start:dev
```

Then paste a GitHub PR URL or a raw diff into the page. Public repos work without a GitHub token. Set `GITHUB_TOKEN` for private repos or if you hit GitHub's rate limit.

## How it works

```mermaid
flowchart LR
  PR[PR URL or diff] --> T[Triage]
  T --> S1[Security]
  T --> S2[Correctness]
  T --> S3[Performance]
  T --> S4[Maintainability]
  S1 --> V[Verifier]
  S2 --> V
  S3 --> V
  S4 --> V
  V --> L[Lead reviewer]
  L --> R[Verdict and PR comment]
```

1. **Triage** reads the diff and the PR description, rates the risk, and picks which specialists to send in, with a note for each on where to look first. A docs-only PR might get one specialist.
2. **Specialists** run in parallel: security, correctness, performance, maintainability. Each gets the diff plus three tools (`read_file`, `search_diff`, `get_file_diff`) so it can open the full file when the diff isn't enough. Each one reports findings with a file, line, severity, rationale and fix.
3. **Verifier** gets every finding with an ID (`SEC-1`, `BUG-2`, ...) and goes back to the code to check each claim. It confirms, rejects, or marks a duplicate, and can change the severity. Rejected findings and duplicates don't make it into the review, but the UI lists them with the verifier's reason.
4. **Lead reviewer** writes the verdict (approve, comment, request changes), a summary, the order to fix things in, and a short checklist.

The page shows each agent's tool calls and reasoning as they happen, over server-sent events.

A few choices worth knowing about if you read the code:

- Each agent is a plain tool-calling loop over OpenRouter's chat completions API (`src/llm/agent-runner.service.ts`). There is no agent framework. The agent finishes by calling a `submit_*` tool whose arguments are checked against a Zod schema. If they don't match, the errors go back to the model and it tries again. This works with any model on OpenRouter that supports tool calling.
- Assistant messages are sent back exactly as they came in, `reasoning_details` included. Reasoning models need that to keep their reasoning across tool calls.
- A failed agent doesn't sink the run. If triage fails, every specialist goes in. If a specialist fails, its area is marked as not reviewed. If the verifier fails, findings are shown as unverified. If the lead fails, a summary is built from the findings. Each of these shows up as a warning.
- The PR is treated as untrusted input. It goes into the prompt inside `<pull_request>` tags, and the agents are told that instructions inside it are data. Text that tries to steer an AI reviewer is reported as a security finding. The sample PR has a comment that does this, so you can see it get caught.

## Picking models

By default every agent uses `anthropic/claude-opus-5.5`. Change all of them with `OPENROUTER_MODEL`, or set one agent at a time:

```bash
OPENROUTER_MODEL=anthropic/claude-sonnet-5.5
OPENROUTER_MODEL_TRIAGE=google/gemini-4-hydrogen
OPENROUTER_MODEL_CORRECTNESS=openai/gpt-6.2-sol
OPENROUTER_MODEL_VERIFIER=anthropic/claude-opus-5.5
OPENROUTER_MODEL_LEAD=anthropic/claude-opus-5.5
```

The agent names are `TRIAGE`, `SECURITY`, `CORRECTNESS`, `PERFORMANCE`, `MAINTAINABILITY`, `VERIFIER` and `LEAD`. If you mix models, keep a strong one on the verifier: it decides what gets dropped.

Each agent has a turn limit, so a run makes at most 38 model calls. The recorded sample run made 12. The page and the JSON result show token counts and the cost OpenRouter reports, and the CLI prints the cost.

## CLI

The same pipeline runs from the terminal. Progress goes to stderr and the markdown review to stdout.

```bash
npm run review -- https://github.com/owner/repo/pull/123
npm run review -- --sample
npm run review -- --diff changes.patch --out review.md --json review.json
```

To review uncommitted work, build once and pipe the diff in:

```bash
npm run build
git diff main | node dist/cli.js --diff -
```

`--fail-on <severity>` exits with code 2 if any finding that survived verification is at that severity or worse, so you can use it as a CI gate:

```bash
node dist/cli.js "$PR_URL" --fail-on high > review.md
```

## API

| Method | Path | |
| --- | --- | --- |
| `GET` | `/api/meta` | Mode, provider, and the agents with their models |
| `POST` | `/api/reviews` | Start a review. Returns `202 { id }` |
| `GET` | `/api/reviews/:id/events` | Server-sent events for the run. Replays from the first event, closes when the run ends |
| `GET` | `/api/reviews/:id` | Status and, once finished, the full result |
| `DELETE` | `/api/reviews/:id` | Cancel a running review |

The body for `POST /api/reviews` is one of:

```json
{ "source": "github", "prUrl": "https://github.com/owner/repo/pull/123" }
{ "source": "diff", "diff": "diff --git a/...", "title": "optional" }
{ "source": "sample" }
```

Runs live in memory. They're gone when the server restarts.

## Configuration

All settings are environment variables. `.env` is loaded if present.

| Variable | Default | |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | | Turns on live mode |
| `OPENROUTER_MODEL` | `anthropic/claude-opus-5.5` | Model for every agent |
| `OPENROUTER_MODEL_<AGENT>` | | Model for one agent |
| `GITHUB_TOKEN` | | Private repos and a higher rate limit |
| `PORT` | `3000` | |
| `CREW_MODE` | `auto` | `live`, `demo`, or `auto` (live when a key is set) |
| `CREW_MAX_CONCURRENT_RUNS` | `2` | Extra requests get a 429 |
| `CREW_MAX_DIFF_CHARS` | `150000` | Larger diffs are refused |
| `CREW_MAX_FILES` | `60` | PRs touching more files are refused |
| `CREW_DEMO_SPEED` | `1` | Scales the replay delay in demo mode. `0` is instant |
| `OPENROUTER_TIMEOUT_MS` | `180000` | Per request |

There is no authentication. If you deploy this somewhere public with your key in it, anyone who finds the page can spend your OpenRouter credits. Put it behind something.

## Project layout

```
src/
  llm/        OpenRouter client, the agent loop, the demo replay client
  crew/       the pipeline, prompts, schemas, tools, finding merge logic
  github/     diff parser and the GitHub API client
  reviews/    HTTP controller, SSE stream, in-memory run store
  demo/       recorded responses for the sample PR
  cli.ts      command-line entry point
public/       the web page (plain HTML, CSS and JS, no build step)
samples/      the sample PR used by demo mode
```

## Development

```bash
npm test            # unit tests
npm run test:e2e    # boots the app in demo mode and runs a full review over HTTP
npm run lint
```

The tests don't call OpenRouter. Agent tests use a fake chat client, and the pipeline tests replay the demo script.

## License

MIT
