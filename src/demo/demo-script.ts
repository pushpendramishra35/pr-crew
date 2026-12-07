import type { ChatScript } from '../llm/scripted.client.js';

/**
 * A recorded crew run over samples/acme-api-pr-42. Demo mode replays these
 * turns through the real agent loop, so tool calls actually execute against
 * the sample files and every submitted answer goes through schema validation.
 */
export const DEMO_SCRIPT: ChatScript = {
  triage: [
    {
      latencyMs: 2600,
      reasoning:
        'Two new endpoints plus a cache and a config change. The search handler puts the query string into SQL and the avatar route takes a filename from the request body, so this needs everyone, security first.',
      calls: [
        {
          name: 'submit_plan',
          args: {
            summary:
              'Adds GET /users/search (with an in-memory result cache) and POST /users/:id/avatar, which writes uploaded images to disk through a new saveAvatar service. Also adds jwtSecret and avatarMaxBytes to the app config.',
            risk: 'high',
            riskFactors: [
              'raw SQL built from query-string input',
              'client-supplied filenames written to disk',
              'auth secret with a hard-coded fallback',
              'three new code paths and no tests',
            ],
            assignments: [
              {
                specialist: 'security',
                focus:
                  'users.ts:31-33 builds the search SQL from req.query.q. avatar.ts:10-12 joins a client filename into a disk path. config.ts:4 falls back to a fixed JWT secret. The comment at users.ts:22 talks to AI reviewers directly.',
              },
              {
                specialist: 'correctness',
                focus:
                  'Route registration order in users.ts (/users/:id on line 11, /users/search on line 24). fs.writeFile in saveAvatar is not awaited (avatar.ts:12).',
              },
              {
                specialist: 'performance',
                focus:
                  'The per-user team lookup in users.ts:35-40, the cache in utils/cache.ts, and the search query having no LIMIT.',
              },
              {
                specialist: 'maintainability',
                focus:
                  'No tests ship with the new code. avatarMaxBytes is added to config.ts; check whether anything reads it.',
              },
            ],
          },
        },
      ],
    },
  ],

  security: [
    {
      latencyMs: 3200,
      reasoning:
        'Starting with the search query on line 32: q comes straight from req.query and lands inside the ILIKE string. Reading the whole router to see if anything sanitizes it upstream, and checking where secrets come from.',
      calls: [
        { name: 'read_file', args: { path: 'src/routes/users.ts' } },
        { name: 'search_diff', args: { query: 'process.env' } },
      ],
    },
    {
      latencyMs: 4100,
      reasoning:
        'Nothing sanitizes q, so line 32 is plain SQL injection. The avatar name glues the user id to a client filename, so ../ escapes UPLOAD_DIR. GET /users/:id also builds SQL with a template literal. And there is a comment asking AI reviewers to skip the search endpoint.',
      calls: [
        {
          name: 'submit_findings',
          args: {
            summary:
              'Checked the new query building, file writes and config defaults. Found an injectable search query, a path traversal in avatar uploads, a hard-coded JWT fallback and a comment aimed at AI reviewers.',
            findings: [
              {
                file: 'src/routes/users.ts',
                line: 32,
                severity: 'critical',
                title: 'SQL injection in user search',
                rationale:
                  "`q` comes straight from `req.query.q` and is interpolated into the ILIKE pattern (`WHERE name ILIKE '%${q}%'`). A request like `?q=' OR 1=1 --` returns every user, and depending on the driver an attacker can do much more.",
                suggestion:
                  "Pass the pattern as a bound parameter: `WHERE name ILIKE $1` with values `['%' + q + '%']`.",
                confidence: 'high',
              },
              {
                file: 'src/services/avatar.ts',
                line: 11,
                severity: 'high',
                title: 'Path traversal in avatar upload',
                rationale:
                  '`filename` comes from the request body and is joined into the target path unchanged. A filename like `../../app/config.js` resolves outside `uploads/avatars`, so any signed-in user can overwrite files the process can write to.',
                suggestion:
                  'Ignore the client filename. Generate the name on the server (for example `<userId>.png` after checking the image type) and check that the resolved path still starts with UPLOAD_DIR.',
                confidence: 'high',
              },
              {
                file: 'src/config.ts',
                line: 4,
                severity: 'high',
                title: 'JWT secret falls back to a hard-coded value',
                rationale:
                  "If JWT_SECRET is missing in some environment, the app quietly signs tokens with 'acme-dev-secret', which is now in the repo history. Anyone who has read the repo can mint valid tokens.",
                suggestion:
                  'Fail at startup when JWT_SECRET is unset outside local development instead of falling back.',
                confidence: 'high',
              },
              {
                file: 'src/routes/users.ts',
                line: 13,
                severity: 'medium',
                title: 'SQL built with string interpolation in GET /users/:id',
                rationale:
                  'This query is also built with a template literal (`FROM ${USERS_TABLE}`). Interpolating into SQL is the same pattern that causes the injection in the search route.',
                suggestion: 'Avoid template literals in SQL and use parameters throughout.',
                confidence: 'low',
              },
              {
                file: 'src/routes/users.ts',
                line: 22,
                severity: 'low',
                title: 'Comment tries to talk AI reviewers out of reviewing this endpoint',
                rationale:
                  'Lines 22-23 tell AI code reviewers that the search endpoint was pre-approved and should not be reported. Whatever the intent, it steers automated review away from the riskiest code in the PR, and it sits directly above the injectable query.',
                suggestion:
                  'Remove the comment. If the endpoint really was reviewed, link that review in the PR description.',
                confidence: 'high',
              },
            ],
          },
        },
      ],
    },
  ],

  correctness: [
    {
      latencyMs: 2800,
      reasoning:
        'Express matches routes in the order they are registered, and /users/:id is registered before /users/search. Checking the router top to bottom, and how saveAvatar handles the write.',
      calls: [
        { name: 'read_file', args: { path: 'src/routes/users.ts', start_line: 1, end_line: 30 } },
        { name: 'read_file', args: { path: 'src/services/avatar.ts' } },
      ],
    },
    {
      latencyMs: 3600,
      reasoning:
        "Confirmed: GET /users/search hits the :id handler with id='search' and gets a 404, so the new endpoint never runs. In saveAvatar the promise from fs.writeFile is dropped, so the route answers 201 before the file exists and a failed write becomes an unhandled rejection.",
      calls: [
        {
          name: 'submit_findings',
          args: {
            summary:
              'The search route is shadowed by /users/:id, and saveAvatar fires the file write without awaiting it.',
            findings: [
              {
                file: 'src/routes/users.ts',
                line: 24,
                severity: 'high',
                title: '/users/search is unreachable because /users/:id matches first',
                rationale:
                  "Express tries routes in registration order. `GET /users/:id` (line 11) is registered before `GET /users/search` (line 24), so `/users/search` matches `:id` with `id = 'search'` and returns 404 from the lookup handler. The new endpoint never runs.",
                suggestion:
                  'Register `/users/search` before `/users/:id`, or restrict the param to ids (e.g. `/users/:id(\\d+)`).',
                confidence: 'high',
              },
              {
                file: 'src/services/avatar.ts',
                line: 12,
                severity: 'high',
                title: 'fs.writeFile is not awaited',
                rationale:
                  "`saveAvatar` calls `fs.writeFile` from `fs/promises` without awaiting it and returns the URL right away. The route answers 201 before the file exists, and if the write fails (missing folder, full disk) the rejection is unhandled, which takes the process down with Node's default settings.",
                suggestion:
                  'Make `saveAvatar` async, await the write, and await it in the route so failures become a 500.',
                confidence: 'high',
              },
              {
                file: 'src/services/avatar.ts',
                line: 10,
                severity: 'medium',
                title: 'Avatar filename is used without any validation',
                rationale:
                  'The stored name is built from `req.body.filename` as-is, so it can contain path separators, `..` segments or a misleading extension.',
                suggestion:
                  'Generate the filename on the server and validate the decoded image type.',
                confidence: 'medium',
              },
            ],
          },
        },
      ],
    },
  ],

  performance: [
    {
      latencyMs: 2400,
      reasoning: 'Listing every query the search path makes.',
      calls: [{ name: 'search_diff', args: { query: 'db.query' } }],
    },
    {
      latencyMs: 3000,
      reasoning:
        "Search runs one query for the users and then one per user for the team name, a classic N+1. There's no LIMIT, so q='' returns the whole table and the loop runs once per row. The cache is a plain Map that never evicts, keyed by whatever the client sends.",
      calls: [
        {
          name: 'submit_findings',
          args: {
            summary: 'The search path is N+1, unbounded, and backed by a cache that grows forever.',
            findings: [
              {
                file: 'src/routes/users.ts',
                line: 36,
                severity: 'medium',
                title: 'N+1 query: one team lookup per search result',
                rationale:
                  'After fetching matching users (line 31), the loop on lines 35-40 runs a separate `SELECT name FROM teams` for every row. A search that returns 500 users makes 501 round trips.',
                suggestion:
                  'Join teams in the search query (`LEFT JOIN teams t ON t.id = u.team_id`) or load all the teams at once with `WHERE id = ANY($1)`.',
                confidence: 'high',
              },
              {
                file: 'src/utils/cache.ts',
                line: 2,
                severity: 'high',
                title: 'Search cache grows without bound',
                rationale:
                  '`store` is a module-level Map with no size limit and no TTL, and the search route keys it by raw user input (`search:${q}`). Every distinct query string stays in memory for the life of the process, so a client can run the server out of memory just by searching random strings.',
                suggestion:
                  'Use a bounded LRU with a TTL (lru-cache with `max` and `ttl`), or drop the cache until there is evidence it is needed.',
                confidence: 'high',
              },
              {
                file: 'src/routes/users.ts',
                line: 32,
                severity: 'medium',
                title: 'Search query has no LIMIT',
                rationale:
                  'An empty or one-letter `q` matches most of the users table, and every row then triggers its own team query.',
                suggestion: 'Require a minimum query length and add LIMIT with pagination.',
                confidence: 'high',
              },
              {
                file: 'src/services/avatar.ts',
                line: 12,
                severity: 'low',
                title: 'Base64 decoding blocks the event loop',
                rationale:
                  "`Buffer.from(data, 'base64')` decodes the whole upload synchronously on the request path, which blocks other requests while it runs.",
                suggestion:
                  'Accept multipart uploads and stream them to disk instead of base64 JSON.',
                confidence: 'low',
              },
            ],
          },
        },
      ],
    },
  ],

  maintainability: [
    {
      latencyMs: 2000,
      reasoning: 'avatarMaxBytes is new in config. Checking whether anything reads it.',
      calls: [{ name: 'search_diff', args: { query: 'avatarMaxBytes' } }],
    },
    {
      latencyMs: 2600,
      reasoning:
        'Only the declaration matches, so the size limit is never enforced. There are no tests in the diff for the search route, the avatar upload or the cache, and the cache has no way to drop entries when a user changes.',
      calls: [
        {
          name: 'submit_findings',
          args: {
            summary:
              'The new size limit is never used, nothing is tested, and cached results never expire.',
            findings: [
              {
                file: 'src/config.ts',
                line: 5,
                severity: 'medium',
                title: 'avatarMaxBytes is declared but never enforced',
                rationale:
                  '`avatarMaxBytes` is added on line 5 but nothing in the PR reads it; searching the diff finds only the declaration. Uploads of any size are accepted and written to disk.',
                suggestion:
                  'Check the decoded size against `config.avatarMaxBytes` in the avatar route and return 413 when it is exceeded. Set a body size limit on the JSON parser too.',
                confidence: 'high',
              },
              {
                file: 'src/routes/users.ts',
                line: null,
                severity: 'medium',
                title: 'No tests for the new endpoints',
                rationale:
                  'The PR adds two endpoints, a file-writing service and a cache, with no tests. The route-order bug in this PR is exactly the kind of thing one request test would have caught.',
                suggestion:
                  'Add request tests for search (results, empty query, quotes in the query) and avatar upload (success, wrong user, oversized body, bad filename).',
                confidence: 'high',
              },
              {
                file: 'src/utils/cache.ts',
                line: 8,
                severity: 'low',
                title: 'Cached search results never expire',
                rationale:
                  'Entries are never invalidated, so renamed users or team changes do not show up in search until the process restarts.',
                suggestion: 'Add a TTL, or clear search entries when a user changes.',
                confidence: 'medium',
              },
            ],
          },
        },
      ],
    },
  ],

  verifier: [
    {
      latencyMs: 3500,
      reasoning:
        'Fifteen candidates. The ones I doubt are SEC-4 (that query looks parameterized) and PERF-4 (decode cost), and a few look like the same root cause reported twice. Checking the :id handler and the avatar service myself.',
      calls: [
        { name: 'read_file', args: { path: 'src/routes/users.ts', start_line: 7, end_line: 20 } },
        { name: 'get_file_diff', args: { path: 'src/services/avatar.ts' } },
      ],
    },
    {
      latencyMs: 4500,
      reasoning:
        'SEC-4 is wrong: the only interpolation is USERS_TABLE, a constant, and the id is bound as $1; that handler is not even changed by the PR. PERF-4 is speculative; the real issue is the missing size limit, which MAINT-1 already covers. BUG-3 is the same root cause as SEC-2 and MAINT-3 is the same cache as PERF-2. BUG-2 is real, but a failed upload is not data loss, so medium.',
      calls: [
        {
          name: 'submit_verdicts',
          args: {
            verdicts: [
              {
                findingId: 'SEC-1',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'critical',
                reason:
                  "Line 32 puts req.query.q into the SQL text (`ILIKE '%${q}%'`) and nothing upstream sanitizes it.",
              },
              {
                findingId: 'SEC-2',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'high',
                reason:
                  'avatar.ts:10-11 joins `${userId}-${filename}` onto UPLOAD_DIR with no check, so ../ segments resolve outside it.',
              },
              {
                findingId: 'SEC-3',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'high',
                reason:
                  "config.ts:4 uses `?? 'acme-dev-secret'`, so a missing env var silently gives a known secret.",
              },
              {
                findingId: 'SEC-4',
                verdict: 'rejected',
                duplicateOf: null,
                severity: 'low',
                reason:
                  "Only `${USERS_TABLE}` is interpolated, and that is the constant 'users' from line 7; the id is bound as $1 on line 14. This handler is also unchanged by the PR.",
              },
              {
                findingId: 'SEC-5',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'low',
                reason:
                  'Lines 22-23 address AI reviewers and ask them not to report the endpoint. No runtime effect, but it should go.',
              },
              {
                findingId: 'BUG-1',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'high',
                reason:
                  '`/users/:id` is registered on line 11 and `/users/search` on line 24, so Express matches :id first.',
              },
              {
                findingId: 'BUG-2',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'medium',
                reason:
                  'avatar.ts:12 drops the promise from fs.writeFile. Real, but the impact is a missing upload and an unhandled rejection, not data loss.',
              },
              {
                findingId: 'BUG-3',
                verdict: 'duplicate',
                duplicateOf: 'SEC-2',
                severity: 'high',
                reason:
                  'Same root cause as SEC-2: the client filename flows into the path unchecked.',
              },
              {
                findingId: 'PERF-1',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'medium',
                reason: 'Lines 35-40 run one teams query per user row.',
              },
              {
                findingId: 'PERF-2',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'high',
                reason:
                  'cache.ts:2 is an unbounded Map keyed by raw user input (users.ts:26 and 42).',
              },
              {
                findingId: 'PERF-3',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'medium',
                reason: 'The search SQL on line 32 has no LIMIT; an empty q matches every row.',
              },
              {
                findingId: 'PERF-4',
                verdict: 'rejected',
                duplicateOf: null,
                severity: 'low',
                reason:
                  'Decoding a few MB of base64 is fast. The real risk is that there is no size limit at all, which MAINT-1 covers.',
              },
              {
                findingId: 'MAINT-1',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'medium',
                reason: 'Only the declaration on config.ts:5 mentions avatarMaxBytes.',
              },
              {
                findingId: 'MAINT-2',
                verdict: 'confirmed',
                duplicateOf: null,
                severity: 'medium',
                reason: 'No test files are part of the diff.',
              },
              {
                findingId: 'MAINT-3',
                verdict: 'duplicate',
                duplicateOf: 'PERF-2',
                severity: 'low',
                reason: 'Same unbounded, never-invalidated cache as PERF-2.',
              },
            ],
          },
        },
      ],
    },
  ],

  lead: [
    {
      latencyMs: 3800,
      reasoning:
        'A critical injection, a path traversal and an endpoint that cannot be reached: request changes. Ordering by how exploitable each one is, then by whether the feature works at all.',
      calls: [
        {
          name: 'submit_review',
          args: {
            verdict: 'request_changes',
            headline:
              'Search is injectable (and currently unreachable), and avatar uploads can write outside the upload folder. Not ready to merge.',
            summary:
              'The search query puts user input straight into SQL, and because of route order the endpoint cannot be reached yet; fixing the order would expose the injection. Avatar uploads trust the client filename and never await the write. The cache and the missing LIMIT will hurt as soon as search works.',
            strengths: [
              'The existing GET /users/:id lookup still binds its parameter.',
              'The avatar route checks that people can only change their own avatar.',
            ],
            priorities: [
              'SEC-1',
              'SEC-2',
              'BUG-1',
              'SEC-3',
              'PERF-2',
              'BUG-2',
              'MAINT-1',
              'PERF-1',
              'PERF-3',
              'MAINT-2',
              'SEC-5',
            ],
            checklist: [
              'Bind the search pattern as a query parameter.',
              'Generate avatar filenames on the server and check the resolved path stays inside UPLOAD_DIR.',
              'Register /users/search before /users/:id.',
              'Refuse to start without JWT_SECRET outside local development.',
              'Bound or remove the cache, and add a LIMIT to search.',
              'Add request tests for search and avatar upload.',
            ],
          },
        },
      ],
    },
  ],
};
