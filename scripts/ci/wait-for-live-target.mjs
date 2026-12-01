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
// The target counts as settled when, for several polls in a row that span a
// fresh read of the release state:
//   - `GET /system/status` answers, the backend node reports itself ready and
//     no started cluster node is still initialising a partition,
//   - the UI serves its page,
//   - no recent `release-dev` run is queued or running for either repository,
//     and
//   - the target runs the commit that the last successful `release-dev` run
//     published (or one of a later run that failed or was cancelled, which
//     may have pushed its image before it stopped).
//
// A `release-dev` run that has been queued or running for longer than
// STUCK_RELEASE_MS is reported as stuck and ignored: UI releases have hung in
// the image build until GitHub cancelled them six hours later.
//
// Exit code 1 means the target was not reachable at the deadline and did not
// come back within UNAVAILABLE_GRACE_MS. A reachable target that does not
// settle in time only produces a warning, so a stuck release or a manual
// deployment cannot block the suite for good. When the release state of a
// component cannot be read from GitHub at all, only the target itself is
// checked for it; when it could be read before, the gate waits for a
// successful read again and settles on the last known state only after
// UNREADABLE_AFTER_FAILURES failed reads in a row.

const RELEASE_WORKFLOW = 'release-dev.yaml';
const RELEASE_RUNS = 20;
const STUCK_RELEASE_MS = 30 * 60_000;
const SHORT_COMMIT_LENGTH = 12;
const REQUEST_TIMEOUT_MS = 10_000;
const RELEASE_REFRESH_MS = 30_000;
const UNREADABLE_AFTER_FAILURES = 3;
const PROGRESS_LOG_MS = 60_000;
const UNAVAILABLE_GRACE_MS = 5 * 60_000;
const UI_COMMIT_META = /<meta\s+name="zenbpm-build-commit"\s+content="([0-9a-f]+)"/i;

function readPositive(name, fallback) {
  const raw = process.env[name]?.trim();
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
  return typeof value === 'string' && /^[0-9a-f]+$/i.test(value) ? value : '';
}

async function fetchText(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  return { status: response.status, ok: response.ok, body: await response.text() };
}

function describeError(error) {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : '';
  return `${error.message}${cause}`;
}

/**
 * Reads what the target runs right now.
 * `unavailable` is set when the target cannot serve the suite at all.
 */
async function probeTarget(baseURL) {
  let status;
  try {
    const response = await fetchText(new URL('system/status', baseURL));
    if (!response.ok) {
      return { unavailable: `GET /system/status returned ${response.status}` };
    }
    status = JSON.parse(response.body);
  } catch (error) {
    return { unavailable: `GET /system/status failed: ${describeError(error)}` };
  }

  let page;
  try {
    page = await fetchText(baseURL);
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

/** Reads the active and the published `release-dev` runs of a repository. */
async function readRelease(apiURL, credentials) {
  const url = `${apiURL}/repos/${credentials.repository}/actions/workflows/${RELEASE_WORKFLOW}/runs`
    + `?per_page=${RELEASE_RUNS}`;
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };

  let response;
  if (credentials.token) {
    response = await fetchText(url, { ...headers, Authorization: `Bearer ${credentials.token}` });
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      // The job token may not cover the other repository; public runs need no token.
      credentials.token = undefined;
      response = undefined;
    }
  }
  response ??= await fetchText(url, headers);
  if (!response.ok) {
    throw new Error(`GitHub returned ${response.status} for the ${RELEASE_WORKFLOW} runs of ${credentials.repository}`);
  }

  // Every ref may publish the `dev` image, and a re-run keeps its place in the
  // list, so all recent runs count rather than the newest one on main.
  const runs = JSON.parse(response.body).workflow_runs ?? [];
  const now = Date.now();
  const pending = [];
  const stuck = [];
  for (const run of runs) {
    if (run.status === 'completed') continue;
    const startedAt = Date.parse(run.run_started_at || run.created_at);
    const entry = { id: run.id, commit: run.head_sha, status: run.status };
    (now - startedAt > STUCK_RELEASE_MS ? stuck : pending).push(entry);
  }

  const completed = runs
    .filter(run => run.status === 'completed')
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  const lastSuccess = completed.findIndex(run => run.conclusion === 'success');
  // Newest first, ending with the last successful run.
  const published = lastSuccess === -1 ? [] : completed.slice(0, lastSuccess + 1).map(run => run.head_sha);

  return { pending, stuck, published };
}

/** Lists why the reachable target is not settled yet; an empty list means it is. */
function unsettledReasons(target, releases) {
  const reasons = [...target.unhealthy];

  for (const [component, release] of Object.entries(releases)) {
    for (const run of release.pending) {
      reasons.push(`${component} ${RELEASE_WORKFLOW} run for ${short(run.commit)} is ${run.status}`);
    }
    if (release.pending.length > 0 || release.published.length === 0) continue;

    const deployed = component === 'backend' ? target.backendCommit : target.uiCommit;
    if (deployed && !release.published.some(commit => commit.startsWith(deployed))) {
      reasons.push(`${component} runs ${deployed}, released is ${short(release.published.at(-1))}`);
    }
  }
  return reasons;
}

async function main() {
  const baseURLValue = process.env.E2E_BASE_URL?.trim();
  if (!baseURLValue) throw new Error('E2E_BASE_URL must be set.');
  const baseURL = new URL(baseURLValue.endsWith('/') ? baseURLValue : `${baseURLValue}/`);

  const apiURL = (process.env.GITHUB_API_URL?.trim() || 'https://api.github.com').replace(/\/+$/, '');
  const token = process.env.GITHUB_TOKEN?.trim() || undefined;
  const credentials = {
    backend: { repository: process.env.LIVE_TARGET_BACKEND_REPOSITORY?.trim() || 'pbinitiative/zenbpm', token },
    UI: { repository: process.env.GITHUB_REPOSITORY?.trim() || 'pbinitiative/zenbpm-ui', token },
  };
  const timeoutMs = readPositive('LIVE_TARGET_TIMEOUT_SECONDS', 20 * 60) * 1000;
  const pollMs = readPositive('LIVE_TARGET_POLL_SECONDS', 5) * 1000;
  const stablePolls = Math.ceil(readPositive('LIVE_TARGET_STABLE_POLLS', 6));

  const started = Date.now();
  const noRelease = { pending: [], stuck: [], published: [] };
  const releases = { backend: noRelease, UI: noRelease };
  // When each component's release state was last read successfully, and how
  // many reads in a row have failed since.
  const reads = { backend: { at: null, failures: 0, error: '' }, UI: { at: null, failures: 0, error: '' } };
  const reportedStuck = new Set();
  let refreshedAt = -Infinity;
  let settledSince = null;
  let settledPolls = 0;
  let lastState = '';
  let lastLogAt = -Infinity;

  // The release state must have been read again while the target looked
  // settled, or a release that started meanwhile would go unnoticed. A
  // component that could never be read is not waited for (only the target is
  // checked), and one whose reads keep failing settles on its last known state.
  const releasesFresh = since => Object.values(reads).every(read =>
    read.at === null || read.at > since || read.failures >= UNREADABLE_AFTER_FAILURES);

  for (;;) {
    if (Date.now() - refreshedAt >= RELEASE_REFRESH_MS) {
      refreshedAt = Date.now();
      for (const [component, componentCredentials] of Object.entries(credentials)) {
        const read = reads[component];
        try {
          releases[component] = await readRelease(apiURL, componentCredentials);
          Object.assign(read, { at: Date.now(), failures: 0, error: '' });
        } catch (error) {
          // Keep the last known state: forgetting a running release would let
          // the gate pass right before its rollout.
          const message = describeError(error);
          if (read.error !== message) {
            console.log(`::warning::Cannot read the ${component} dev release state: ${message}`);
          }
          read.failures += 1;
          read.error = message;
          if (read.at !== null && read.failures === UNREADABLE_AFTER_FAILURES) {
            console.log(
              `::warning::The ${component} dev release state failed to load ${read.failures} times in a row; `
              + 'settling on the last known state.',
            );
          }
        }
        for (const run of releases[component].stuck) {
          if (reportedStuck.has(run.id)) continue;
          reportedStuck.add(run.id);
          console.log(
            `::warning::Ignoring the ${component} ${RELEASE_WORKFLOW} run ${run.id} for ${short(run.commit)}: `
            + `${run.status} for more than ${STUCK_RELEASE_MS / 60_000} minutes.`,
          );
        }
      }
    }

    const target = await probeTarget(baseURL);
    const reasons = target.unavailable ? [target.unavailable] : unsettledReasons(target, releases);

    if (reasons.length === 0) {
      settledSince ??= Date.now();
      settledPolls += 1;
      if (settledPolls >= stablePolls && releasesFresh(settledSince)) {
        const describe = (commit, release) => commit || (release.published.length > 0 ? 'unknown' : 'not checked');
        console.log(
          `Live test target is settled: backend ${describe(target.backendCommit, releases.backend)}, `
          + `UI ${describe(target.uiCommit, releases.UI)}.`,
        );
        return 0;
      }
    } else {
      settledSince = null;
      settledPolls = 0;
    }

    const elapsedMs = Date.now() - started;
    const state = reasons.length === 0 ? 'settling' : reasons.join('; ');
    if (state !== lastState || Date.now() - lastLogAt >= PROGRESS_LOG_MS) {
      const elapsed = Math.round(elapsedMs / 1000);
      console.log(reasons.length === 0
        ? `[${elapsed}s] Target answers as expected; confirming that it stays that way.`
        : `[${elapsed}s] Waiting: ${state}`);
      lastState = state;
      lastLogAt = Date.now();
    }

    // A target that answers as expected only needs its remaining confirmation polls.
    if (reasons.length > 0 && elapsedMs >= timeoutMs) {
      const minutes = Math.round(timeoutMs / 60_000);
      if (!target.unavailable) {
        console.log(
          `::warning::The live test target did not settle within ${minutes} minutes (${state}). `
          + 'Running the tests anyway; a deployment during the run can fail them.',
        );
        return 0;
      }
      // The deadline may fall into the downtime of the very rollout the gate waits for.
      if (elapsedMs >= timeoutMs + UNAVAILABLE_GRACE_MS) {
        const total = Math.round((timeoutMs + UNAVAILABLE_GRACE_MS) / 60_000);
        console.log(`::error::The live test target did not become ready within ${total} minutes: ${state}`);
        return 1;
      }
    }

    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.log(`::error::${describeError(error)}`);
  process.exitCode = 1;
}
