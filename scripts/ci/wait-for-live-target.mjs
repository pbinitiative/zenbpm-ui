#!/usr/bin/env node
// Waits until the live test target (E2E_BASE_URL) is settled, so the live
// Playwright suite does not start against a deployment that is about to be
// replaced.
//
// The dev environment redeploys itself after every `release-dev` run of the
// backend and of the UI, and a backend rollout takes the whole target down
// for a couple of minutes. A feature that spans both repositories merges into
// both at once, the UI release finishes first and triggers the live suite,
// and the slower backend release then lands in the middle of the run.
//
// The target counts as settled when, for several polls in a row that return
// the same commits and span a fresh read of the release state:
//   - `GET /system/status` answers, the backend node reports itself ready and
//     no started cluster node is still initialising a partition,
//   - the UI serves its page,
//   - no `release-dev` run is queued or running for either repository, and
//   - the target runs the commit that the last release published.
//
// The last release is the newest successful `release-dev` run, unless a later
// run failed or was cancelled after it pushed its image. The publish step of
// such a run tells: when it succeeded, only that run's commit is expected;
// when it never ran, the run is ignored; when it stopped part-way, its commit
// and the one before it are both accepted.
//
// A `release-dev` run that has been queued or running for longer than
// STUCK_RELEASE_MS is reported as stuck and ignored: UI releases have hung in
// the image build until GitHub cancelled them six hours later.
//
// At the deadline, a target that is ready but waits for a release or runs an
// unexpected commit only produces a warning, so a stuck release or a manual
// deployment cannot block the suite for good. A target that is unreachable or
// reports itself not ready gets UNAVAILABLE_GRACE_MS more and then fails the
// step with exit code 1.
//
// The release state of a component has to be read from GitHub at least once
// while the target looks settled. After UNREADABLE_AFTER_FAILURES failed
// reads in a row the gate stops waiting for it: it settles on the last state
// it read, or checks only the target when it never read one.
//
// The gate writes `backend_commit`, `ui_commit` and `run_suite` to
// $GITHUB_OUTPUT. `run_suite` is `false` when the target runs another UI
// commit than LIVE_TARGET_TESTED_UI_COMMIT, the one the tests were checked
// out from: a newer release went out while this run waited, and its own run
// tests it.

import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RELEASE_WORKFLOW = 'release-dev.yaml';
// The step of each `release-dev` workflow that pushes the `dev` image.
const PUBLISH_STEP = { backend: 'release build', UI: 'Build and publish Docker image' };
const RUNS_PER_PAGE = 100;
const MAX_RUN_PAGES = 5;
// GitHub allows a re-run for 30 days after the first attempt, and a re-run
// keeps its place in the list. Reading the list back that far therefore shows
// every run that can be active.
const RERUN_WINDOW_MS = 31 * 24 * 60 * 60_000;
const STUCK_RELEASE_MS = 30 * 60_000;
const SHORT_COMMIT_LENGTH = 12;
const REQUEST_TIMEOUT_MS = 10_000;
const RELEASE_REFRESH_MS = 30_000;
const UNREADABLE_AFTER_FAILURES = 3;
const PROGRESS_LOG_MS = 60_000;
const UNAVAILABLE_GRACE_MS = 5 * 60_000;
const UI_COMMIT_META = /<meta\s+name="zenbpm-build-commit"\s+content="([0-9a-f]+)"/i;

function readPositive(env, name, fallback) {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number.`);
  }
  return value;
}

function short(commit) {
  return commit.slice(0, SHORT_COMMIT_LENGTH);
}

/** Returns the commit id, or '' for a missing one or a placeholder such as "unknown". */
function knownCommit(value) {
  return typeof value === 'string' && /^[0-9a-f]+$/i.test(value) ? value.toLowerCase() : '';
}

async function fetchText(io, url, headers = {}) {
  const response = await io.fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  return { status: response.status, ok: response.ok, headers: response.headers, body: await response.text() };
}

function describeError(error) {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : '';
  return `${error.message}${cause}`;
}

/**
 * Reads what the target runs right now.
 * `unavailable` is set when the target cannot serve the suite at all, and
 * `unhealthy` lists why a target that answers is not ready for it.
 */
async function probeTarget(io, baseURL) {
  let status;
  try {
    const response = await fetchText(io, new URL('system/status', baseURL));
    if (!response.ok) {
      return { unavailable: `GET /system/status returned ${response.status}` };
    }
    status = JSON.parse(response.body);
  } catch (error) {
    return { unavailable: `GET /system/status failed: ${describeError(error)}` };
  }

  let page;
  try {
    page = await fetchText(io, baseURL);
  } catch (error) {
    return { unavailable: `GET / failed: ${describeError(error)}` };
  }
  if (!page.ok || !page.body.includes('id="root"')) {
    return { unavailable: `GET / did not return the UI page (status ${page.status})` };
  }

  const unhealthy = [];
  const health = status?.health;
  if (health?.ok === false) {
    const reasons = Array.isArray(health.reasons) && health.reasons.length > 0 ? `: ${health.reasons.join('; ')}` : '';
    unhealthy.push(`backend node is not ready${reasons}`);
  }
  // `health` covers only the node that answered. A node that restarted in a
  // rolling update reports itself as started while its partitions catch up.
  for (const node of Object.values(status?.nodes ?? {})) {
    if (node?.state === 'NodeStateError') unhealthy.push(`cluster node ${node.id} is in error`);
    if (node?.state !== 'NodeStateStarted') continue;
    for (const partition of Object.values(node.partitions ?? {})) {
      if (partition?.state !== 'NodePartitionStateInitialized') {
        unhealthy.push(`partition ${partition?.id} on node ${node.id} is ${partition?.state}`);
      }
    }
  }

  return {
    backendCommit: knownCommit(status?.git?.commitId),
    // Builds from before the meta tag existed carry no commit in the page.
    uiCommit: knownCommit(page.body.match(UI_COMMIT_META)?.[1]),
    unhealthy,
  };
}

/** GitHub answers 403 or 429 when a rate limit is exhausted. */
function rateLimited(response) {
  if (response.status !== 403 && response.status !== 429) return false;
  return response.headers.get('x-ratelimit-remaining') === '0'
    || response.headers.has('retry-after')
    || /rate limit/i.test(response.body);
}

/** Reads a GitHub API resource of `source.repository`; `what` names it in errors. */
async function readGitHub(io, source, url, what) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };

  let response;
  if (source.token) {
    response = await fetchText(io, url, { ...headers, Authorization: `Bearer ${source.token}` });
    // The job token may not cover the other repository; public runs need no
    // token. An exhausted rate limit says nothing about the token, and
    // without it the limit is far lower.
    const tokenRejected = response.status === 401 || response.status === 404
      || (response.status === 403 && !rateLimited(response));
    if (tokenRejected) {
      source.token = undefined;
      response = undefined;
    }
  }
  response ??= await fetchText(io, url, headers);
  if (!response.ok) {
    const limit = rateLimited(response) ? ' (rate limit)' : '';
    throw new Error(`GitHub returned ${response.status}${limit} for ${what} of ${source.repository}`);
  }
  return JSON.parse(response.body);
}

/**
 * Tells whether a run that did not succeed pushed its image:
 * 'published', 'unpublished', or 'ambiguous' when it stopped while pushing.
 */
async function readPublishOutcome(io, apiURL, source, run) {
  const key = `${run.id}/${run.run_attempt}`;
  const cached = source.publishOutcomes.get(key);
  if (cached) return cached;

  const url = `${apiURL}/repos/${source.repository}/actions/runs/${run.id}/jobs?per_page=100`;
  const { jobs = [] } = await readGitHub(io, source, url, `the jobs of ${RELEASE_WORKFLOW} run ${run.id}`);
  const steps = jobs.flatMap(job => job.steps ?? []);
  const publish = steps.find(step => step.name === source.publishStep);

  let outcome = 'ambiguous';
  if (publish?.conclusion === 'success') {
    outcome = 'published';
  } else if (publish ? publish.conclusion === 'skipped' : steps.length === 0) {
    // The step was skipped, or the run stopped before any step started. Steps
    // without the publish step mean that it was renamed, which says nothing.
    outcome = 'unpublished';
  }
  source.publishOutcomes.set(key, outcome);
  return outcome;
}

/** Reads the active `release-dev` runs of a repository and what its last release published. */
async function readRelease(io, apiURL, source) {
  const runsById = new Map();
  for (let page = 1; page <= MAX_RUN_PAGES; page += 1) {
    const url = `${apiURL}/repos/${source.repository}/actions/workflows/${RELEASE_WORKFLOW}/runs`
      + `?per_page=${RUNS_PER_PAGE}&page=${page}`;
    const batch = (await readGitHub(io, source, url, `the ${RELEASE_WORKFLOW} runs`)).workflow_runs ?? [];
    for (const run of batch) runsById.set(run.id, run);
    if (batch.length < RUNS_PER_PAGE || io.now() - Date.parse(batch.at(-1).created_at) > RERUN_WINDOW_MS) break;
  }
  const runs = [...runsById.values()];

  // Every ref may publish the `dev` image, so all runs count rather than the
  // newest one on main.
  const active = runs
    .filter(run => run.status !== 'completed')
    .map(run => ({
      id: run.id,
      commit: run.head_sha,
      status: run.status,
      startedAt: Date.parse(run.run_started_at || run.created_at),
    }));

  // Newest first: the commits of runs that may have pushed their image, down
  // to the newest run that certainly did.
  const completed = runs
    .filter(run => run.status === 'completed')
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  const published = [];
  let certain = false;
  for (const run of completed) {
    const outcome = run.conclusion === 'success' ? 'published' : await readPublishOutcome(io, apiURL, source, run);
    if (outcome === 'unpublished') continue;
    published.push(run.head_sha);
    if (outcome === 'published') {
      certain = true;
      break;
    }
  }

  // Without a run that certainly published, the expected commit is unknown.
  return { active, published: certain ? published : [] };
}

/** Lists the commits that differ between two answers of the target. */
function commitChanges(before, after) {
  const changes = [];
  for (const [component, key] of [['backend', 'backendCommit'], ['UI', 'uiCommit']]) {
    if (before[key] !== after[key]) {
      changes.push(`${component} answered with ${after[key] || 'no commit'} after ${before[key] || 'no commit'}`);
    }
  }
  return changes;
}

function isStuck(run, now) {
  return now - run.startedAt > STUCK_RELEASE_MS;
}

/** Lists why the reachable target is not settled yet; an empty list means it is. */
function unsettledReasons(target, releases, now) {
  const reasons = [...target.unhealthy];

  for (const [component, release] of Object.entries(releases)) {
    // Runs are judged against the current time: when GitHub stops answering,
    // a run from the last state it returned still becomes stuck.
    const pending = release.active.filter(run => !isStuck(run, now));
    for (const run of pending) {
      reasons.push(`${component} ${RELEASE_WORKFLOW} run for ${short(run.commit)} is ${run.status}`);
    }
    if (pending.length > 0 || release.published.length === 0) continue;

    const deployed = component === 'backend' ? target.backendCommit : target.uiCommit;
    if (deployed && !release.published.some(commit => commit.toLowerCase().startsWith(deployed))) {
      reasons.push(`${component} runs ${deployed}, released is ${release.published.map(short).join(' or ')}`);
    }
  }
  return reasons;
}

const defaultIO = {
  env: process.env,
  fetch: (...args) => fetch(...args),
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  log: line => console.log(line),
};

/**
 * Waits for a settled target and returns the exit code of the step.
 * `io` replaces the environment, the network and the clock in tests.
 */
export async function waitForLiveTarget(overrides = {}) {
  const io = { ...defaultIO, ...overrides };
  const { env, log } = io;
  const output = io.output ?? ((name, value) => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
  });

  const baseURLValue = env.E2E_BASE_URL?.trim();
  if (!baseURLValue) throw new Error('E2E_BASE_URL must be set.');
  const baseURL = new URL(baseURLValue.endsWith('/') ? baseURLValue : `${baseURLValue}/`);

  const apiURL = (env.GITHUB_API_URL?.trim() || 'https://api.github.com').replace(/\/+$/, '');
  const token = env.GITHUB_TOKEN?.trim() || undefined;
  const source = (component, repository) => ({
    repository, token, publishStep: PUBLISH_STEP[component], publishOutcomes: new Map(),
  });
  const sources = {
    backend: source('backend', env.LIVE_TARGET_BACKEND_REPOSITORY?.trim() || 'pbinitiative/zenbpm'),
    UI: source('UI', env.GITHUB_REPOSITORY?.trim() || 'pbinitiative/zenbpm-ui'),
  };
  const testedUICommit = knownCommit(env.LIVE_TARGET_TESTED_UI_COMMIT?.trim());
  const timeoutMs = readPositive(env, 'LIVE_TARGET_TIMEOUT_SECONDS', 20 * 60) * 1000;
  const pollMs = readPositive(env, 'LIVE_TARGET_POLL_SECONDS', 5) * 1000;
  const stablePolls = Math.ceil(readPositive(env, 'LIVE_TARGET_STABLE_POLLS', 6));

  const started = io.now();
  const noRelease = { active: [], published: [] };
  const releases = { backend: noRelease, UI: noRelease };
  // When each component's release state was last read successfully, and how
  // many reads in a row have failed since.
  const reads = { backend: { at: null, failures: 0, error: '' }, UI: { at: null, failures: 0, error: '' } };
  const reportedStuck = new Set();
  let refreshedAt = -Infinity;
  // The answer of the target that started the current run of settled polls.
  let settledTarget = null;
  let settledSince = null;
  let settledPolls = 0;
  let lastState = '';
  let lastLogAt = -Infinity;

  // The release state must have been read while the target looked settled, or
  // a release that is running would go unnoticed. That holds for the first
  // read too: one failed read must not switch the check off.
  const releasesFresh = since => Object.values(reads).every(read =>
    (read.at !== null && read.at > since) || read.failures >= UNREADABLE_AFTER_FAILURES);

  /** Ends the gate for a target the suite could run against. */
  const pass = target => {
    // The tests were checked out from one UI commit. Against another one they
    // fail on its changes, or pass without covering them.
    const superseded = Boolean(testedUICommit && target.uiCommit && !testedUICommit.startsWith(target.uiCommit));
    if (superseded) {
      log(
        `::notice::Skipping the suite: its tests come from UI commit ${short(testedUICommit)}, `
        + `but the target runs ${target.uiCommit}.`,
      );
    }
    output('backend_commit', target.backendCommit);
    output('ui_commit', target.uiCommit);
    output('run_suite', String(!superseded));
    return 0;
  };

  for (;;) {
    if (io.now() - refreshedAt >= RELEASE_REFRESH_MS) {
      refreshedAt = io.now();
      for (const [component, componentSource] of Object.entries(sources)) {
        const read = reads[component];
        try {
          releases[component] = await readRelease(io, apiURL, componentSource);
          Object.assign(read, { at: io.now(), failures: 0, error: '' });
        } catch (error) {
          // Keep the last known state: forgetting a running release would let
          // the gate pass right before its rollout.
          const message = describeError(error);
          if (read.error !== message) {
            log(`::warning::Cannot read the ${component} dev release state: ${message}`);
          }
          read.failures += 1;
          read.error = message;
          if (read.failures === UNREADABLE_AFTER_FAILURES) {
            log(
              `::warning::The ${component} dev release state failed to load ${read.failures} times in a row; `
              + (read.at === null ? 'checking only the target for it.' : 'settling on the last known state.'),
            );
          }
        }
      }
    }

    for (const [component, release] of Object.entries(releases)) {
      for (const run of release.active) {
        if (!isStuck(run, io.now()) || reportedStuck.has(run.id)) continue;
        reportedStuck.add(run.id);
        log(
          `::warning::Ignoring the ${component} ${RELEASE_WORKFLOW} run ${run.id} for ${short(run.commit)}: `
          + `${run.status} for more than ${STUCK_RELEASE_MS / 60_000} minutes.`,
        );
      }
    }

    const target = await probeTarget(io, baseURL);
    const notReady = target.unavailable ? [target.unavailable] : target.unhealthy;
    const reasons = target.unavailable ? notReady : unsettledReasons(target, releases, io.now());

    // Answers from two deployments in turn are a rollout, not a settled
    // target, also when both commits are acceptable. Counting the change as a
    // reason keeps the deadline in force for a target that never stops changing.
    if (reasons.length === 0 && settledTarget) reasons.push(...commitChanges(settledTarget, target));

    if (reasons.length === 0) {
      settledTarget ??= target;
      settledSince ??= io.now();
      settledPolls += 1;
      if (settledPolls >= stablePolls && releasesFresh(settledSince)) {
        const describe = (commit, release) => commit || (release.published.length > 0 ? 'unknown' : 'not checked');
        log(
          `Live test target is settled: backend ${describe(target.backendCommit, releases.backend)}, `
          + `UI ${describe(target.uiCommit, releases.UI)}.`,
        );
        return pass(target);
      }
    } else {
      settledTarget = null;
      settledSince = null;
      settledPolls = 0;
    }

    const elapsedMs = io.now() - started;
    const state = reasons.length === 0 ? 'settling' : reasons.join('; ');
    if (state !== lastState || io.now() - lastLogAt >= PROGRESS_LOG_MS) {
      const elapsed = Math.round(elapsedMs / 1000);
      log(reasons.length === 0
        ? `[${elapsed}s] Target answers as expected; confirming that it stays that way.`
        : `[${elapsed}s] Waiting: ${state}`);
      lastState = state;
      lastLogAt = io.now();
    }

    // A target that answers as expected only needs its remaining confirmation
    // polls. They end: a change of commits is a reason, and a release state
    // that does not load stops being waited for.
    if (reasons.length > 0 && elapsedMs >= timeoutMs) {
      if (notReady.length === 0) {
        const minutes = Math.round(timeoutMs / 60_000);
        log(
          `::warning::The live test target did not settle within ${minutes} minutes (${state}). `
          + 'A deployment during the run can fail the tests.',
        );
        return pass(target);
      }
      // The deadline may fall into the downtime of the very rollout the gate
      // waits for, or into the start-up right after it. The suite cannot run
      // against a target that is down or reports itself not ready.
      if (elapsedMs >= timeoutMs + UNAVAILABLE_GRACE_MS) {
        const total = Math.round((timeoutMs + UNAVAILABLE_GRACE_MS) / 60_000);
        log(`::error::The live test target did not become ready within ${total} minutes: ${notReady.join('; ')}`);
        return 1;
      }
    }

    await io.sleep(pollMs);
  }
}

function invokedDirectly() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    process.exitCode = await waitForLiveTarget();
  } catch (error) {
    console.log(`::error::${describeError(error)}`);
    process.exitCode = 1;
  }
}
