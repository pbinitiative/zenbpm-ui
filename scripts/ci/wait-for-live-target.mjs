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
// The target counts as settled when, for several polls in a row:
//   - `GET /system/status` answers and reports a healthy cluster,
//   - the UI serves its page,
//   - no `release-dev` run is queued or running for either repository, and
//   - the target runs the commits that the latest successful `release-dev`
//     runs published.
//
// Exit code 1 means the target is not reachable at all. A reachable target
// that does not settle in time only produces a warning, so a stuck release or
// a manual deployment cannot block the suite for good.

import { pathToFileURL } from 'node:url';

const RELEASE_WORKFLOW = 'release-dev.yaml';
const RELEASE_BRANCH = 'main';
const SHORT_COMMIT_LENGTH = 12;
const REQUEST_TIMEOUT_MS = 10_000;
const RELEASE_REFRESH_MS = 30_000;
const PROGRESS_LOG_MS = 60_000;

function readSeconds(name, fallback) {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number of seconds.`);
  }
  return value;
}

function short(commit) {
  return commit.slice(0, SHORT_COMMIT_LENGTH);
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
async function probeTarget(baseURL, bundleCache) {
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

  // A production build references its hashed bundles; the Vite dev server does not.
  const bundlePaths = [...page.body.matchAll(/<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/g)]
    .map(match => match[1]);
  let uiBundle = null;
  try {
    const bundles = [];
    for (const path of bundlePaths) {
      if (!bundleCache.has(path)) {
        const bundle = await fetchText(new URL(path, baseURL));
        if (!bundle.ok) {
          return { unavailable: `GET ${path} returned ${bundle.status}` };
        }
        bundleCache.set(path, bundle.body);
      }
      bundles.push(bundleCache.get(path));
    }
    if (bundles.length > 0) uiBundle = bundles.join('\n');
  } catch (error) {
    return { unavailable: `Loading the UI bundle failed: ${describeError(error)}` };
  }

  const backendCommit = typeof status?.git?.commitId === 'string' ? status.git.commitId : '';
  const health = status?.health;
  const unhealthy = health && health.ok === false
    ? `backend reports an unhealthy cluster${
        Array.isArray(health.reasons) && health.reasons.length > 0 ? `: ${health.reasons.join('; ')}` : ''
      }`
    : null;

  return { backendCommit, uiBundle, unhealthy };
}

/** Reads the latest `release-dev` run of a repository. */
async function readLatestRelease(apiURL, repository, token) {
  const url = `${apiURL}/repos/${repository}/actions/workflows/${RELEASE_WORKFLOW}/runs`
    + `?branch=${RELEASE_BRANCH}&per_page=1`;
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };

  let response = await fetchText(url, token ? { ...headers, Authorization: `Bearer ${token}` } : headers);
  if (token && (response.status === 401 || response.status === 403 || response.status === 404)) {
    // The job token may not cover the other repository; public runs need no token.
    response = await fetchText(url, headers);
  }
  if (!response.ok) {
    throw new Error(`GitHub returned ${response.status} for the ${RELEASE_WORKFLOW} runs of ${repository}`);
  }

  const run = JSON.parse(response.body).workflow_runs?.[0];
  if (!run) return { state: 'none' };
  if (run.status !== 'completed') {
    return { state: 'pending', commit: run.head_sha, status: run.status };
  }
  // A failed or cancelled release publishes nothing, so the target keeps what it runs.
  return run.conclusion === 'success' ? { state: 'published', commit: run.head_sha } : { state: 'none' };
}

/** Lists why the reachable target is not settled yet; an empty list means it is. */
export function unsettledReasons(target, releases) {
  const reasons = [];
  if (target.unhealthy) reasons.push(target.unhealthy);

  for (const [component, release] of Object.entries(releases)) {
    if (release.state === 'pending') {
      reasons.push(`${component} ${RELEASE_WORKFLOW} run for ${short(release.commit)} is ${release.status}`);
      continue;
    }
    if (release.state !== 'published') continue;

    if (component === 'backend') {
      const deployed = target.backendCommit;
      if (deployed && !release.commit.startsWith(deployed)) {
        reasons.push(`backend runs ${deployed}, released is ${short(release.commit)}`);
      }
    } else if (target.uiBundle !== null && !target.uiBundle.includes(short(release.commit))) {
      reasons.push(`UI does not run the released ${short(release.commit)} yet`);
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
  const repositories = {
    backend: process.env.LIVE_TARGET_BACKEND_REPOSITORY?.trim() || 'pbinitiative/zenbpm',
    UI: process.env.GITHUB_REPOSITORY?.trim() || 'pbinitiative/zenbpm-ui',
  };
  const timeoutMs = readSeconds('LIVE_TARGET_TIMEOUT_SECONDS', 20 * 60) * 1000;
  const pollMs = readSeconds('LIVE_TARGET_POLL_SECONDS', 5) * 1000;
  const stablePolls = Math.ceil(readSeconds('LIVE_TARGET_STABLE_POLLS', 6));

  const started = Date.now();
  const bundleCache = new Map();
  const releases = { backend: { state: 'none' }, UI: { state: 'none' } };
  const releaseErrors = {};
  let releasesReadAt = -Infinity;
  let settledPolls = 0;
  let lastState = '';
  let lastLogAt = -Infinity;

  for (;;) {
    if (Date.now() - releasesReadAt >= RELEASE_REFRESH_MS) {
      releasesReadAt = Date.now();
      for (const [component, repository] of Object.entries(repositories)) {
        try {
          releases[component] = await readLatestRelease(apiURL, repository, token);
          delete releaseErrors[component];
        } catch (error) {
          // Without the release state only the availability of the target is checked.
          releases[component] = { state: 'none' };
          const message = describeError(error);
          if (releaseErrors[component] !== message) {
            console.log(`::warning::Cannot read the ${component} dev release state: ${message}`);
          }
          releaseErrors[component] = message;
        }
      }
    }

    const target = await probeTarget(baseURL, bundleCache);
    const reasons = target.unavailable ? [target.unavailable] : unsettledReasons(target, releases);

    if (reasons.length === 0) {
      settledPolls += 1;
      if (settledPolls >= stablePolls) {
        const ui = releases.UI.state === 'published' && target.uiBundle !== null
          ? short(releases.UI.commit)
          : 'unknown';
        console.log(`Live test target is settled: backend ${target.backendCommit || 'unknown'}, UI ${ui}.`);
        return 0;
      }
    } else {
      settledPolls = 0;
    }

    const state = reasons.length === 0 ? 'settling' : reasons.join('; ');
    if (state !== lastState || Date.now() - lastLogAt >= PROGRESS_LOG_MS) {
      const elapsed = Math.round((Date.now() - started) / 1000);
      console.log(reasons.length === 0
        ? `[${elapsed}s] Target answers as expected; confirming that it stays that way.`
        : `[${elapsed}s] Waiting: ${state}`);
      lastState = state;
      lastLogAt = Date.now();
    }

    // A target that answers as expected only needs its remaining confirmation polls.
    if (reasons.length > 0 && Date.now() - started >= timeoutMs) {
      const minutes = Math.round(timeoutMs / 60_000);
      if (target.unavailable) {
        console.log(`::error::The live test target did not become ready within ${minutes} minutes: ${state}`);
        return 1;
      }
      console.log(
        `::warning::The live test target did not settle within ${minutes} minutes (${state}). `
        + 'Running the tests anyway; a deployment during the run can fail them.',
      );
      return 0;
    }

    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.log(`::error::${describeError(error)}`);
    process.exitCode = 1;
  }
}
