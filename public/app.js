// Plain DOM, no framework. Everything that comes from the server (PR titles,
// model output) goes in through textContent, never innerHTML.

const $ = (selector, root = document) => root.querySelector(selector);

const VERDICT_LABELS = {
  approve: 'Approve',
  comment: 'Comment',
  request_changes: 'Request changes',
};
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const LOG_LINES = 4;

const state = {
  meta: null,
  source: 'github',
  runId: null,
  events: null,
  lastSeq: 0,
  startedAt: null,
  finishedMs: null,
  timer: null,
  usage: { tokens: 0, cost: 0, hasCost: false },
  result: null,
  severity: 'all',
};

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('data-') || key.startsWith('aria-')) node.setAttribute(key, value);
    else node[key] = value;
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

// Model output often wraps identifiers in backticks. Turn those into <code>
// without parsing anything else as markup.
function inline(text) {
  const fragment = document.createDocumentFragment();
  String(text ?? '')
    .split(/`([^`\n]+)`/)
    .forEach((part, i) => {
      if (!part) return;
      fragment.append(i % 2 ? el('code', { text: part }) : document.createTextNode(part));
    });
  return fragment;
}

function formatTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatCost(usd) {
  if (usd === null || usd === undefined) return '–';
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

async function api(path, options) {
  const response = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = Array.isArray(body?.message) ? body.message.join('; ') : body?.message;
    throw new Error(message || `Request failed (${response.status})`);
  }
  return body;
}

/* ---------- setup ---------- */

async function init() {
  try {
    state.meta = await api('/api/meta');
  } catch (error) {
    showFormError(`Could not reach the server: ${error.message}`);
    return;
  }

  const badge = $('#mode-badge');
  const live = state.meta.mode === 'live';
  badge.textContent = live ? `live · ${state.meta.provider}` : 'demo mode';
  badge.classList.toggle('live', live);
  badge.hidden = false;

  buildPipeline();

  for (const tab of document.querySelectorAll('.tabs button')) {
    tab.addEventListener('click', () => selectSource(tab.dataset.source));
  }
  selectSource(live ? 'github' : 'sample');

  $('#run-form').addEventListener('submit', onSubmit);
  $('#copy-markdown').addEventListener('click', copyMarkdown);
  $('#download-json').addEventListener('click', downloadJson);

  const fromHash = new URLSearchParams(location.hash.slice(1)).get('run');
  if (fromHash) attach(fromHash);
}

function selectSource(source) {
  state.source = source;
  for (const tab of document.querySelectorAll('.tabs button')) {
    tab.setAttribute('aria-selected', String(tab.dataset.source === source));
  }
  for (const panel of document.querySelectorAll('.tab-panel')) {
    panel.hidden = panel.dataset.panel !== source;
  }

  const demo = state.meta?.mode === 'demo';
  const blocked = demo && source !== 'sample';
  $('#run-button').disabled = blocked;
  $('#mode-note').textContent = blocked
    ? 'There is no OpenRouter key on this server, so it can only replay the sample PR.'
    : demo
      ? 'Demo mode: this replays a recorded run through the real pipeline. No API calls.'
      : 'Each agent calls its model through OpenRouter. Cost is shown as the run goes.';
  hideFormError();
}

function buildPipeline() {
  for (const stage of document.querySelectorAll('.stage')) {
    $('.cards', stage).replaceChildren();
  }
  for (const agent of state.meta.agents) {
    const card = el(
      'div',
      { class: 'agent', 'data-agent': agent.id, 'data-status': 'waiting', title: agent.blurb },
      el(
        'div',
        { class: 'agent-head' },
        el('span', { class: 'agent-tag', text: agent.tag }),
        el('span', { class: 'agent-name', text: agent.name }),
        el('span', { class: 'agent-status', text: 'waiting' }),
      ),
      el('div', { class: 'agent-model', text: agent.model }),
      el(
        'div',
        { class: 'agent-body' },
        el('div', { class: 'agent-blurb', text: agent.blurb }),
        el('ol', { class: 'agent-log' }),
      ),
      el('div', { class: 'agent-foot' }),
    );
    $(`.stage[data-stage="${agent.stage}"] .cards`).append(card);
  }
}

function card(agentId) {
  return $(`.agent[data-agent="${agentId}"]`);
}

function setStatus(agentId, status, label = status) {
  const node = card(agentId);
  if (!node) return;
  node.dataset.status = status;
  $('.agent-status', node).textContent = label;
}

function setFoot(agentId, ...children) {
  const node = card(agentId);
  if (node) $('.agent-foot', node).replaceChildren(...children);
}

function log(agentId, text, kind) {
  const node = card(agentId);
  if (!node) return;
  const blurb = $('.agent-blurb', node);
  if (blurb) blurb.remove();
  const list = $('.agent-log', node);
  list.append(el('li', { class: kind, text, title: text }));
  while (list.children.length > LOG_LINES) list.firstElementChild.remove();
}

/* ---------- starting and following a run ---------- */

async function onSubmit(event) {
  event.preventDefault();
  hideFormError();

  let body;
  if (state.source === 'github') {
    const prUrl = $('#pr-url').value.trim();
    if (!prUrl) return showFormError('Paste a pull request URL first.');
    body = { source: 'github', prUrl };
  } else if (state.source === 'diff') {
    const diff = $('#diff-input').value;
    if (!diff.trim()) return showFormError('Paste a diff first.');
    body = { source: 'diff', diff };
  } else {
    body = { source: 'sample' };
  }

  const button = $('#run-button');
  button.disabled = true;
  button.textContent = 'Starting…';
  try {
    const { id } = await api('/api/reviews', { method: 'POST', body: JSON.stringify(body) });
    history.replaceState(null, '', `#run=${id}`);
    attach(id);
  } catch (error) {
    showFormError(error.message);
  } finally {
    button.textContent = 'Start review';
    selectSource(state.source);
  }
}

function attach(runId) {
  state.events?.close();
  clearInterval(state.timer);
  Object.assign(state, {
    runId,
    lastSeq: 0,
    startedAt: null,
    finishedMs: null,
    usage: { tokens: 0, cost: 0, hasCost: false },
    result: null,
    severity: 'all',
  });

  if (state.meta) buildPipeline();
  $('#run').hidden = false;
  $('#result').hidden = true;
  $('#run-error').hidden = true;
  $('#pr-title').textContent = 'Loading…';
  $('#pr-meta').replaceChildren();
  $('#stat-findings').textContent = '–';
  renderStats();
  $('#run').scrollIntoView({ behavior: 'smooth', block: 'start' });

  state.timer = setInterval(renderStats, 100);
  const source = new EventSource(`/api/reviews/${encodeURIComponent(runId)}/events`);
  state.events = source;

  source.onmessage = (message) => {
    const event = JSON.parse(message.data);
    // EventSource reconnects on its own and the server replays from the start.
    if (event.seq <= state.lastSeq) return;
    state.lastSeq = event.seq;
    handle(event);
  };

  source.onerror = async () => {
    if (source.readyState !== EventSource.CLOSED || state.events !== source) return;
    clearInterval(state.timer);
    try {
      const snapshot = await api(`/api/reviews/${encodeURIComponent(runId)}`);
      if (snapshot.result) showResult(snapshot.result);
      else if (snapshot.error) showRunError(snapshot.error);
    } catch (error) {
      showRunError(error.message);
    }
  };
}

function finish() {
  state.events?.close();
  state.events = null;
  clearInterval(state.timer);
  renderStats();
}

function handle(event) {
  switch (event.type) {
    case 'run.started':
      state.startedAt = Date.parse(event.at);
      for (const [agentId, model] of Object.entries(event.models)) {
        const node = card(agentId);
        if (node) $('.agent-model', node).textContent = model;
      }
      break;

    case 'pr.loaded':
      renderPr(event.pr);
      break;

    case 'agent.started':
      setStatus(event.agentId, 'running', 'working');
      setFoot(event.agentId);
      break;

    case 'agent.reasoning':
      log(event.agentId, event.text.replace(/\s+/g, ' ').trim(), 'think');
      break;

    case 'agent.tool':
      if (event.ok) log(event.agentId, `${event.tool} ${event.args}`.trim(), 'tool');
      else log(event.agentId, `${event.tool}: ${event.detail}`, 'err');
      break;

    case 'agent.completed': {
      setStatus(event.agentId, 'done');
      setFoot(
        event.agentId,
        el('strong', { text: event.summary }),
        ` · ${event.turns} ${event.turns === 1 ? 'turn' : 'turns'} · ${formatSeconds(event.durationMs)}`,
      );
      state.usage.tokens += event.usage.inputTokens + event.usage.outputTokens;
      if (event.usage.costUsd !== null) {
        state.usage.cost += event.usage.costUsd;
        state.usage.hasCost = true;
      }
      renderStats();
      break;
    }

    case 'agent.failed':
      setStatus(event.agentId, 'failed');
      setFoot(event.agentId, event.error);
      break;

    case 'agent.skipped':
      setStatus(event.agentId, 'skipped', 'skipped');
      setFoot(event.agentId, event.reason);
      break;

    case 'run.completed':
      finish();
      showResult(event.result);
      break;

    case 'run.failed':
      finish();
      showRunError(event.error);
      break;
  }
}

function renderStats() {
  let elapsed = 0;
  if (state.finishedMs !== null) elapsed = state.finishedMs;
  else if (state.startedAt) elapsed = Math.max(0, Date.now() - state.startedAt);
  $('#stat-time').textContent = formatSeconds(elapsed);
  $('#stat-tokens').textContent = formatTokens(state.usage.tokens);
  $('#stat-cost').textContent = state.usage.hasCost ? formatCost(state.usage.cost) : '–';
}

function renderPr(pr) {
  $('#pr-title').textContent = pr.title;
  const meta = $('#pr-meta');
  const parts = [];
  if (pr.repo) {
    const label = pr.number ? `${pr.repo}#${pr.number}` : pr.repo;
    parts.push(
      pr.url
        ? el('a', { href: pr.url, target: '_blank', rel: 'noopener', text: label })
        : el('span', { text: label }),
    );
  }
  if (pr.author) parts.push(el('span', { text: `by ${pr.author}` }));
  if (pr.baseRef && pr.headRef) parts.push(el('span', { text: `${pr.headRef} → ${pr.baseRef}` }));
  parts.push(
    el(
      'span',
      {},
      `${pr.files.length} ${pr.files.length === 1 ? 'file' : 'files'} `,
      el('span', { class: 'add', text: `+${pr.additions}` }),
      ' ',
      el('span', { class: 'del', text: `−${pr.deletions}` }),
    ),
  );
  meta.replaceChildren(...parts);
}

function showRunError(message) {
  finish();
  const node = $('#run-error');
  node.textContent = message;
  node.hidden = false;
}

function showFormError(message) {
  const node = $('#form-error');
  node.textContent = message;
  node.hidden = false;
}

function hideFormError() {
  $('#form-error').hidden = true;
}

/* ---------- results ---------- */

function showResult(result) {
  state.result = result;
  state.finishedMs = result.durationMs;
  state.usage.tokens = result.usage.inputTokens + result.usage.outputTokens;
  state.usage.hasCost = result.usage.costUsd !== null;
  state.usage.cost = result.usage.costUsd ?? 0;
  renderStats();

  // A late viewer may have missed nothing (events replay), but a snapshot
  // fallback skips them, so make sure the header and cards are filled in.
  renderPr(result.pr);
  for (const agent of result.agents) {
    const node = card(agent.agentId);
    if (!node || node.dataset.status === agent.status) continue;
    setStatus(agent.agentId, agent.status);
    if (agent.note) setFoot(agent.agentId, agent.note);
  }

  const { review } = result;
  const verdict = $('#verdict');
  verdict.dataset.verdict = review.verdict;
  $('#verdict-label').textContent = VERDICT_LABELS[review.verdict] ?? review.verdict;
  $('#verdict-headline').replaceChildren(inline(review.headline));
  $('#verdict-summary').replaceChildren(inline(review.summary));

  const dropped = result.filtered.length;
  $('#stat-findings').textContent = String(result.findings.length);
  $('#findings-count').textContent = dropped
    ? `${result.findings.length} kept, ${dropped} dropped`
    : String(result.findings.length);

  renderSeverityFilter();
  renderFindings();
  renderFiltered();

  $('#warnings').replaceChildren(
    ...result.warnings.map((text) => el('div', { class: 'warning', text })),
  );
  $('#warnings').hidden = result.warnings.length === 0;

  $('#checklist').replaceChildren(
    ...review.checklist.map((item, i) => {
      const id = `check-${i}`;
      return el(
        'li',
        {},
        el('input', { type: 'checkbox', id }),
        el('label', { htmlFor: id }, inline(item)),
      );
    }),
  );
  $('#checklist-block').hidden = review.checklist.length === 0;

  $('#strengths').replaceChildren(...review.strengths.map((item) => el('li', {}, inline(item))));
  $('#strengths-block').hidden = review.strengths.length === 0;

  const names = Object.fromEntries(state.meta?.agents.map((a) => [a.id, a.name]) ?? []);
  $('#agents-table').replaceChildren(
    ...result.agents.map((agent) =>
      el(
        'tr',
        { title: agent.model },
        el('td', { text: names[agent.agentId] ?? agent.agentId }),
        el('td', { text: agent.status === 'skipped' ? '–' : String(agent.turns) }),
        el('td', { text: agent.status === 'skipped' ? '–' : formatSeconds(agent.durationMs) }),
        el('td', { text: formatTokens(agent.usage.inputTokens + agent.usage.outputTokens) }),
        el('td', { text: formatCost(agent.usage.costUsd) }),
      ),
    ),
  );

  $('#result').hidden = false;
}

function renderSeverityFilter() {
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  for (const finding of state.result.findings) counts[finding.severity] += 1;

  const options = [['all', `All ${state.result.findings.length}`]];
  for (const severity of SEVERITIES) {
    if (counts[severity]) options.push([severity, `${severity} ${counts[severity]}`]);
  }

  $('#severity-filter').replaceChildren(
    ...options.map(([value, label]) => {
      const button = el('button', {
        type: 'button',
        text: label,
        'aria-pressed': String(state.severity === value),
      });
      button.addEventListener('click', () => {
        state.severity = value;
        renderSeverityFilter();
        renderFindings();
      });
      return button;
    }),
  );
}

function renderFindings() {
  const list = $('#findings');
  const findings = state.result.findings.filter(
    (f) => state.severity === 'all' || f.severity === state.severity,
  );
  if (findings.length === 0) {
    list.replaceChildren(
      el('li', {
        class: 'empty',
        text: state.result.findings.length
          ? 'Nothing at this severity.'
          : 'No problems worth raising. Nice.',
      }),
    );
    return;
  }
  list.replaceChildren(...findings.map((f) => el('li', {}, findingCard(f, false))));
}

function renderFiltered() {
  const details = $('#filtered');
  const { filtered } = state.result;
  details.hidden = filtered.length === 0;
  $('summary', details).textContent =
    `${filtered.length} ${filtered.length === 1 ? 'finding' : 'findings'} dropped by the verifier`;
  $('ol', details).replaceChildren(...filtered.map((f) => el('li', {}, findingCard(f, true))));
}

function where(finding) {
  return finding.line ? `${finding.file}:${finding.line}` : finding.file;
}

function findingCard(finding, dropped) {
  const names = Object.fromEntries(state.meta?.agents.map((a) => [a.id, a.name]) ?? []);
  const raisedBy = [finding.raisedBy, ...finding.alsoRaisedBy]
    .map((id) => names[id] ?? id)
    .join(', ');

  const tag = dropped
    ? el('span', {
        class: 'verdict-tag',
        text:
          finding.verdict === 'duplicate' ? `duplicate of ${finding.duplicateOf}` : finding.verdict,
      })
    : null;

  const body = el(
    'div',
    { class: 'finding-body' },
    el('p', {}, inline(finding.rationale)),
    el('h5', { text: 'Suggested fix' }),
    el('p', { class: 'pre' }, inline(finding.suggestion)),
  );

  if (finding.verifierNote) {
    body.append(
      el('h5', { text: 'Verifier' }),
      el('p', { class: 'note' }, inline(finding.verifierNote)),
    );
  }

  const facts = [`raised by ${raisedBy}`, `${finding.confidence} confidence`];
  if (finding.originalSeverity !== finding.severity) {
    facts.push(`severity changed from ${finding.originalSeverity}`);
  }
  if (finding.mergedIds.length) facts.push(`merged ${finding.mergedIds.join(', ')}`);
  body.append(el('div', { class: 'finding-facts' }, ...facts.map((text) => el('span', { text }))));

  return el(
    'details',
    { class: 'finding' },
    el(
      'summary',
      {},
      el('span', { class: `sev sev-${finding.severity}`, text: finding.severity }),
      el('span', { class: 'finding-title' }, inline(finding.title), tag),
      el('span', { class: 'finding-loc', text: `${finding.id} · ${where(finding)}` }),
    ),
    body,
  );
}

async function copyMarkdown() {
  if (!state.result) return;
  const button = $('#copy-markdown');
  try {
    await navigator.clipboard.writeText(state.result.markdown);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => (button.textContent = 'Copy as PR comment'), 1500);
}

function downloadJson() {
  if (!state.result) return;
  const blob = new Blob([JSON.stringify(state.result, null, 2)], { type: 'application/json' });
  const link = el('a', {
    href: URL.createObjectURL(blob),
    download: `pr-crew-${state.result.runId}.json`,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

window.addEventListener('hashchange', () => {
  const id = new URLSearchParams(location.hash.slice(1)).get('run');
  if (id && id !== state.runId) attach(id);
});

init();
