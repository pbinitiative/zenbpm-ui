// Scenarios for wait-for-live-target.mjs against a simulated target, GitHub
// API and clock. Run with `pnpm test:ci-scripts`.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { waitForLiveTarget } from './wait-for-live-target.mjs';

const START = Date.parse('2026-12-01T08:00:00Z');
const BACKEND = 'pbinitiative/zenbpm';
const UI = 'pbinitiative/zenbpm-ui';
const commit = letter => letter.repeat(40);
const [A, B, C, U, V] = ['a', 'b', 'c', 'd', 'e'].map(commit);
const short = value => value.slice(0, 12);
const iso = seconds => new Date(START + seconds * 1000).toISOString();

let nextRunId = 1;

/** A `release-dev` run; times are seconds relative to the start of the gate. */
function run(headSha, { status = 'completed', conclusion = 'success', startedAt = -3600, endedAt, createdAt, id } = {}) {
  const completed = status === 'completed';
  return {
    id: id ?? nextRunId++,
    head_sha: headSha,
    status,
    conclusion: completed ? conclusion : null,
    run_attempt: 1,
    created_at: iso(createdAt ?? startedAt),
    run_started_at: iso(startedAt),
    updated_at: iso(completed ? endedAt ?? startedAt + 600 : startedAt),
  };
}

/** The jobs of a run whose publish step ended with `conclusion`; `null` for a run without steps. */
function jobs(component, conclusion) {
  const name = component === 'backend' ? 'release build' : 'Build and publish Docker image';
  const steps = conclusion === null ? [] : [
    { name: 'checkout code', status: 'completed', conclusion: 'success' },
    { name, status: 'completed', conclusion },
  ];
  return [{ name: 'dev / release', status: 'completed', steps }];
}

const json = (body, init) => new Response(JSON.stringify(body), init);
const healthyNodes = {
  'node-1': {
    id: 'node-1',
    state: 'NodeStateStarted',
    partitions: { 1: { id: 1, state: 'NodePartitionStateInitialized' } },
  },
};

/** Answers for the target from `{ backend, ui, down, notReady, nodes }`, or from a function of the time. */
function targetOf(state) {
  return (url, seconds) => {
    const now = typeof state === 'function' ? state(seconds) : state;
    if (now.down) return new Response('no available server', { status: 503 });
    if (url.pathname === '/system/status') {
      return json({
        git: { commitId: short(now.backend) },
        health: { ok: !now.notReady, reasons: now.notReady ? [now.notReady] : [] },
        nodes: now.nodes ?? healthyNodes,
      });
    }
    const meta = now.ui ? `<meta name="zenbpm-build-commit" content="${short(now.ui)}">` : '';
    return new Response(`<html><head>${meta}</head><body><div id="root"></div></body></html>`);
  };
}

/**
 * Answers for the GitHub API. Each repository maps to `{ runs, jobs }` or to
 * a function of the time and the request that returns it, or a `Response`.
 */
function githubOf(repositories) {
  return (url, seconds, request) => {
    const [, repository, resource] = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/actions\/(.+)$/);
    const source = repositories[repository];
    const state = typeof source === 'function' ? source(seconds, request) : source;
    if (state instanceof Response) return state;

    const jobsOf = resource.match(/^runs\/(\d+)\/jobs$/);
    if (jobsOf) {
      const found = state.jobs?.[jobsOf[1]];
      return found instanceof Response ? found : json({ jobs: found ?? [] });
    }
    assert.equal(resource, 'workflows/release-dev.yaml/runs');
    const perPage = Number(url.searchParams.get('per_page'));
    const page = Number(url.searchParams.get('page'));
    return json({ workflow_runs: state.runs.slice((page - 1) * perPage, page * perPage) });
  };
}

const released = (...commits) => ({ runs: commits.map((sha, index) => run(sha, { startedAt: -3600 * (index + 1) })) });

async function simulate({ target, github, env = {} }) {
  let clock = START;
  const seconds = () => (clock - START) / 1000;
  const logs = [];
  const outputs = {};
  const requests = [];
  const exitCode = await waitForLiveTarget({
    env: { E2E_BASE_URL: 'http://ui-dev.zen', GITHUB_TOKEN: 'job-token', ...env },
    fetch: async (input, init) => {
      const url = new URL(input);
      const request = { url, authorized: Boolean(init.headers.Authorization), seconds: seconds() };
      requests.push(request);
      return url.host === 'ui-dev.zen' ? target(url, seconds()) : github(url, seconds(), request);
    },
    now: () => clock,
    sleep: async ms => {
      clock += ms;
      assert.ok(seconds() < 3 * 3600, 'the gate does not end');
    },
    log: line => logs.push(line),
    output: (name, value) => {
      outputs[name] = value;
    },
  });
  const to = repository => requests.filter(request => request.url.pathname.startsWith(`/repos/${repository}/`));
  return { exitCode, logs: logs.join('\n'), outputs, seconds: seconds(), to };
}

test('a quiet target settles once the release state was read again', async () => {
  const result = await simulate({
    target: targetOf({ backend: A, ui: U }),
    github: githubOf({ [BACKEND]: released(A), [UI]: released(U) }),
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.seconds, 30);
  assert.deepEqual(result.outputs, { backend_commit: short(A), ui_commit: short(U), run_suite: 'true' });
  assert.match(result.logs, /Live test target is settled: backend a{12}, UI d{12}\./);
});

test('a failed first read does not switch the release check off', async () => {
  // GitHub fails once, for both repositories, while the backend release is
  // still building. Its rollout follows at 150 s.
  const failsOnce = later => seconds => (seconds === 0 ? new Response('bad gateway', { status: 502 }) : later(seconds));
  const backend = failsOnce(seconds => (seconds < 120
    ? { runs: [run(B, { status: 'in_progress', startedAt: -300, id: 900 }), run(A, { id: 899 })] }
    : { runs: [run(B, { startedAt: -300, endedAt: 120, id: 900 }), run(A, { id: 899 })] }));
  const result = await simulate({
    target: targetOf(seconds => ({ backend: seconds < 150 ? A : B, ui: U })),
    github: githubOf({ [BACKEND]: backend, [UI]: failsOnce(() => released(U)) }),
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.logs, /Cannot read the backend dev release state: GitHub returned 502/);
  assert.match(result.logs, /Cannot read the UI dev release state: GitHub returned 502/);
  assert.match(result.logs, /Waiting: backend release-dev\.yaml run for b{12} is in_progress/);
  assert.ok(result.seconds >= 150, `settled after ${result.seconds} s`);
  assert.equal(result.outputs.backend_commit, short(B));
});

test('two failed reads of one repository do not switch its release check off', async () => {
  const backend = seconds => (seconds < 60
    ? new Response('bad gateway', { status: 502 })
    : { runs: [run(B, { status: 'in_progress', startedAt: -300, id: 898 }), run(A, { id: 897 })] });
  const result = await simulate({
    target: targetOf({ backend: A, ui: U }),
    github: githubOf({ [BACKEND]: backend, [UI]: released(U) }),
    env: { LIVE_TARGET_TIMEOUT_SECONDS: '120' },
  });

  assert.match(result.logs, /did not settle within 2 minutes \(backend release-dev\.yaml run for b{12} is in_progress\)/);
});

test('a release state that never loads leaves only the target to check', async () => {
  const unavailable = () => new Response('bad gateway', { status: 502 });
  const result = await simulate({
    target: targetOf({ backend: A, ui: U }),
    github: githubOf({ [BACKEND]: unavailable, [UI]: unavailable }),
  });

  assert.equal(result.exitCode, 0);
  // Three failed reads, 30 s apart.
  assert.equal(result.seconds, 60);
  assert.match(result.logs, /backend dev release state failed to load 3 times in a row; checking only the target/);
  assert.equal(result.outputs.run_suite, 'true');
});

test('waits through a backend release and its rollout', async () => {
  // The incident: the UI release is out, the backend one finishes at 420 s
  // and its rollout takes the target down from 480 s to 620 s.
  const backend = seconds => (seconds < 420
    ? { runs: [run(B, { status: 'in_progress', startedAt: -180, id: 901 }), run(A)] }
    : { runs: [run(B, { startedAt: -180, endedAt: 420, id: 901 }), run(A)] });
  const target = seconds => {
    if (seconds < 480) return { backend: A, ui: U };
    if (seconds < 620) return { down: true };
    return { backend: B, ui: U, notReady: seconds < 650 ? 'partition 1 on this node is in state initializing' : '' };
  };
  const result = await simulate({
    target: targetOf(target),
    github: githubOf({ [BACKEND]: backend, [UI]: released(U) }),
  });

  assert.equal(result.exitCode, 0);
  assert.ok(result.seconds >= 650, `settled after ${result.seconds} s`);
  assert.match(result.logs, /Waiting: backend runs a{12}, released is b{12}/);
  assert.match(result.logs, /Waiting: GET \/system\/status returned 503/);
  assert.match(result.logs, /Waiting: backend node is not ready: partition 1/);
  assert.equal(result.outputs.backend_commit, short(B));
});

test('a failed run that published its image is the release to wait for', async () => {
  const failed = run(B, { conclusion: 'failure', startedAt: -900, endedAt: -60 });
  const result = await simulate({
    // The rollout of B arrives at 200 s.
    target: targetOf(seconds => ({ backend: seconds < 200 ? A : B, ui: U })),
    github: githubOf({
      [BACKEND]: { runs: [failed, run(A)], jobs: { [failed.id]: jobs('backend', 'success') } },
      [UI]: released(U),
    }),
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.logs, /Waiting: backend runs a{12}, released is b{12}$/m);
  assert.ok(result.seconds >= 200, `settled after ${result.seconds} s`);
  assert.equal(result.outputs.backend_commit, short(B));
});

for (const [title, conclusion] of [['whose publish step was skipped', 'skipped'], ['that never started a step', null]]) {
  test(`a cancelled run ${title} is ignored`, async () => {
    const cancelled = run(V, { conclusion: 'cancelled', startedAt: -900, endedAt: -60 });
    const github = githubOf({
      [BACKEND]: released(A),
      [UI]: { runs: [cancelled, run(U)], jobs: { [cancelled.id]: jobs('UI', conclusion) } },
    });

    const result = await simulate({ target: targetOf({ backend: A, ui: U }), github });
    assert.equal(result.exitCode, 0);
    assert.equal(result.seconds, 30);
    // The outcome of a completed run is read once.
    assert.equal(result.to(UI).filter(request => request.url.pathname.endsWith('/jobs')).length, 1);

    // Its commit on the target is therefore not what the last release published.
    const other = await simulate({
      target: targetOf({ backend: A, ui: V }),
      github,
      env: { LIVE_TARGET_TIMEOUT_SECONDS: '60' },
    });
    assert.match(other.logs, /::warning::The live test target did not settle within 1 minutes \(UI runs e{12}, released is d{12}\)/);
  });
}

test('a run that stopped while publishing leaves both commits acceptable, one at a time', async () => {
  const cancelled = run(B, { conclusion: 'cancelled', startedAt: -900, endedAt: -60 });
  const github = githubOf({
    [BACKEND]: { runs: [cancelled, run(A)], jobs: { [cancelled.id]: jobs('backend', 'cancelled') } },
    [UI]: released(U),
  });

  const stays = await simulate({ target: targetOf({ backend: A, ui: U }), github });
  assert.equal(stays.seconds, 30);
  assert.equal(stays.outputs.backend_commit, short(A));

  // Five answers from A and then B is a rollout: the count starts again after
  // the change at 25 s and needs a read of the release state after that.
  const changes = await simulate({ target: targetOf(seconds => ({ backend: seconds < 25 ? A : B, ui: U })), github });
  assert.match(changes.logs, /^\[25s\] Waiting: backend answered with b{12} after a{12}$/m);
  assert.equal(changes.seconds, 60);
  assert.equal(changes.outputs.backend_commit, short(B));
});

test('a target that keeps changing between acceptable commits still meets the deadline', async () => {
  const cancelled = run(B, { conclusion: 'cancelled', startedAt: -900, endedAt: -60 });
  const alternating = targetOf(seconds => ({ backend: seconds % 10 === 0 ? A : B, ui: U }));
  const ambiguous = await simulate({
    target: alternating,
    github: githubOf({
      [BACKEND]: { runs: [cancelled, run(A)], jobs: { [cancelled.id]: jobs('backend', 'cancelled') } },
      [UI]: released(U),
    }),
  });

  assert.equal(ambiguous.exitCode, 0);
  // The first change after the deadline at 1200 s.
  assert.equal(ambiguous.seconds, 1205);
  assert.match(ambiguous.logs, /::warning::The live test target did not settle within 20 minutes \(backend answered with b{12} after a{12}\)/);
  assert.equal(ambiguous.outputs.run_suite, 'true');

  // Without a release state every commit is acceptable.
  const unavailable = () => new Response('bad gateway', { status: 502 });
  const unread = await simulate({
    target: alternating,
    github: githubOf({ [BACKEND]: unavailable, [UI]: unavailable }),
  });
  assert.equal(unread.exitCode, 0);
  assert.equal(unread.seconds, 1205);
});

test('a target that settles at the deadline finishes its confirmation without a warning', async () => {
  const result = await simulate({
    target: targetOf(seconds => ({ backend: seconds < 1190 ? C : A, ui: U })),
    github: githubOf({ [BACKEND]: released(A), [UI]: released(U) }),
  });

  assert.equal(result.exitCode, 0);
  // Six polls from 1190 s on, with the release state read again at 1200 s.
  assert.equal(result.seconds, 1215);
  assert.doesNotMatch(result.logs, /::warning::/);
});

test('a publish step under another name counts as ambiguous', async () => {
  const failed = run(B, { conclusion: 'failure', startedAt: -900, endedAt: -60 });
  const renamed = [{ name: 'dev / release', steps: [{ name: 'publish', status: 'completed', conclusion: 'success' }] }];
  const github = githubOf({ [BACKEND]: { runs: [failed, run(A)], jobs: { [failed.id]: renamed } }, [UI]: released(U) });

  for (const backend of [A, B]) {
    const result = await simulate({ target: targetOf({ backend, ui: U }), github });
    assert.equal(result.seconds, 30);
  }
});

test('a failed read of the jobs counts as a failed read of the release state', async () => {
  const failed = run(B, { conclusion: 'failure', startedAt: -900, endedAt: -60 });
  const backend = seconds => ({
    runs: [failed, run(A, { id: 902 })],
    jobs: { [failed.id]: seconds < 60 ? new Response('bad gateway', { status: 502 }) : jobs('backend', 'success') },
  });
  const result = await simulate({
    target: targetOf({ backend: A, ui: U }),
    github: githubOf({ [BACKEND]: backend, [UI]: released(U) }),
    env: { LIVE_TARGET_TIMEOUT_SECONDS: '120' },
  });

  assert.match(result.logs, /Cannot read the backend dev release state: GitHub returned 502 for the jobs of release-dev\.yaml run/);
  // Once the jobs load, A is no longer the released commit.
  assert.match(result.logs, /did not settle within 2 minutes \(backend runs a{12}, released is b{12}\)/);
});

test('skips the suite when a newer UI release is deployed than the one under test', async () => {
  const github = githubOf({ [BACKEND]: released(A), [UI]: released(V, U) });
  const target = targetOf({ backend: A, ui: V });

  const superseded = await simulate({ target, github, env: { LIVE_TARGET_TESTED_UI_COMMIT: U } });
  assert.equal(superseded.exitCode, 0);
  assert.deepEqual(superseded.outputs, { backend_commit: short(A), ui_commit: short(V), run_suite: 'false' });
  assert.match(superseded.logs, /::notice::Skipping the suite: its tests come from UI commit d{12}, but the target runs e{12}\./);

  const current = await simulate({ target, github, env: { LIVE_TARGET_TESTED_UI_COMMIT: V } });
  assert.equal(current.outputs.run_suite, 'true');

  // Scheduled and manual runs name no release, and old builds carry no commit.
  const scheduled = await simulate({ target, github, env: { LIVE_TARGET_TESTED_UI_COMMIT: '' } });
  assert.equal(scheduled.outputs.run_suite, 'true');
  const untagged = await simulate({
    target: targetOf({ backend: A, ui: '' }),
    github,
    env: { LIVE_TARGET_TESTED_UI_COMMIT: U },
  });
  assert.deepEqual(untagged.outputs, { backend_commit: short(A), ui_commit: '', run_suite: 'true' });
});

test('a target that is not ready at the deadline fails the step after the grace period', async () => {
  const result = await simulate({
    target: targetOf({ backend: A, ui: U, notReady: 'no cluster leader elected' }),
    github: githubOf({ [BACKEND]: released(A), [UI]: released(U) }),
  });

  assert.equal(result.exitCode, 1);
  assert.equal(result.seconds, 25 * 60);
  assert.match(result.logs, /::error::The live test target did not become ready within 25 minutes: backend node is not ready: no cluster leader elected/);
  assert.deepEqual(result.outputs, {});
});

test('a partition that is still initialising on another node counts as not ready', async () => {
  const nodes = {
    ...healthyNodes,
    'node-2': { id: 'node-2', state: 'NodeStateStarted', partitions: { 1: { id: 1, state: 'NodePartitionStateInitializing' } } },
    'node-3': { id: 'node-3', state: 'NodeStateShutdown', partitions: { 1: { id: 1, state: 'NodePartitionStateLeaving' } } },
  };
  const result = await simulate({
    target: targetOf({ backend: A, ui: U, nodes }),
    github: githubOf({ [BACKEND]: released(A), [UI]: released(U) }),
  });

  assert.equal(result.exitCode, 1);
  assert.match(result.logs, /did not become ready within 25 minutes: partition 1 on node node-2 is NodePartitionStateInitializing$/m);
});

test('an unexpected commit at the deadline only warns, also when the target became ready in the grace period', async () => {
  const github = githubOf({ [BACKEND]: released(A), [UI]: released(U) });

  const ready = await simulate({ target: targetOf({ backend: C, ui: U }), github });
  assert.equal(ready.exitCode, 0);
  assert.equal(ready.seconds, 20 * 60);
  assert.match(ready.logs, /::warning::The live test target did not settle within 20 minutes \(backend runs c{12}, released is a{12}\)/);
  assert.deepEqual(ready.outputs, { backend_commit: short(C), ui_commit: short(U), run_suite: 'true' });

  const late = await simulate({
    target: targetOf(seconds => ({ backend: C, ui: U, notReady: seconds < 1300 ? 'no cluster leader elected' : '' })),
    github,
  });
  assert.equal(late.exitCode, 0);
  assert.equal(late.seconds, 1300);
});

test('a target that stays unreachable fails the step after the grace period', async () => {
  const result = await simulate({
    target: targetOf({ down: true }),
    github: githubOf({ [BACKEND]: released(A), [UI]: released(U) }),
  });

  assert.equal(result.exitCode, 1);
  assert.equal(result.seconds, 25 * 60);
  assert.match(result.logs, /::error::The live test target did not become ready within 25 minutes: GET \/system\/status returned 503/);
});

test('sees a re-run that is older than the newest hundred runs', async () => {
  const day = 24 * 3600;
  // A hundred releases in the last twenty days, and a re-run of an older one.
  const recent = Array.from({ length: 100 }, (_, index) => run(index === 0 ? A : C, { startedAt: -(index + 1) * day / 5 }));
  const backend = seconds => ({
    runs: [
      ...recent,
      seconds < 90
        ? run(B, { status: 'in_progress', createdAt: -25 * day, startedAt: -120, id: 903 })
        : run(B, { createdAt: -25 * day, startedAt: -120, endedAt: 90, id: 903 }),
    ],
  });
  const result = await simulate({
    target: targetOf(seconds => ({ backend: seconds < 100 ? A : B, ui: U })),
    github: githubOf({ [BACKEND]: backend, [UI]: released(U) }),
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.logs, /Waiting: backend release-dev\.yaml run for b{12} is in_progress/);
  assert.ok(result.seconds >= 100, `settled after ${result.seconds} s`);
  assert.equal(result.outputs.backend_commit, short(B));
});

test('reads no further than the window in which a run can be re-run', async () => {
  const day = 24 * 3600;
  const runs = Array.from({ length: 150 }, (_, index) => run(index === 0 ? A : C, { startedAt: -(index + 1) * day / 2 }));
  const result = await simulate({
    target: targetOf({ backend: A, ui: U }),
    github: githubOf({ [BACKEND]: { runs }, [UI]: released(U) }),
  });

  assert.equal(result.seconds, 30);
  assert.deepEqual([...new Set(result.to(BACKEND).map(request => request.url.searchParams.get('page')))], ['1']);
});

test('keeps the token when GitHub answers 403 for a rate limit', async () => {
  const backend = seconds => (seconds === 0
    ? new Response('API rate limit exceeded', { status: 403, headers: { 'x-ratelimit-remaining': '0' } })
    : released(A));
  const result = await simulate({
    target: targetOf({ backend: A, ui: U }),
    github: githubOf({ [BACKEND]: backend, [UI]: released(U) }),
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.logs, /GitHub returned 403 \(rate limit\) for the release-dev\.yaml runs of pbinitiative\/zenbpm/);
  assert.ok(result.to(BACKEND).every(request => request.authorized));
});

test('reads without the token once GitHub rejects it', async () => {
  const backend = (_seconds, request) => (request.authorized
    ? new Response('Resource not accessible by integration', { status: 403 })
    : released(A));
  const result = await simulate({
    target: targetOf({ backend: A, ui: U }),
    github: githubOf({ [BACKEND]: backend, [UI]: released(U) }),
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.seconds, 30);
  assert.deepEqual(result.to(BACKEND).map(request => request.authorized), [true, false, false]);
  assert.ok(result.to(UI).every(request => request.authorized));
});

test('ignores a release that has been running for more than thirty minutes', async () => {
  const result = await simulate({
    target: targetOf({ backend: A, ui: U }),
    github: githubOf({
      [BACKEND]: released(A),
      [UI]: { runs: [run(V, { status: 'in_progress', startedAt: -40 * 60, id: 904 }), run(U)] },
    }),
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.seconds, 30);
  assert.match(result.logs, /::warning::Ignoring the UI release-dev\.yaml run 904 for e{12}: in_progress for more than 30 minutes\./);
});

test('a running release from the last state that loaded still becomes stuck', async () => {
  // Seen running for 25 minutes at the first read; GitHub does not answer after that.
  const ui = seconds => (seconds === 0
    ? { runs: [run(V, { status: 'in_progress', startedAt: -25 * 60, id: 905 }), run(U)] }
    : new Response('bad gateway', { status: 502 }));
  const result = await simulate({
    target: targetOf({ backend: A, ui: U }),
    github: githubOf({ [BACKEND]: released(A), [UI]: ui }),
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.logs, /UI dev release state failed to load 3 times in a row; settling on the last known state/);
  assert.match(result.logs, /::warning::Ignoring the UI release-dev\.yaml run 905/);
  // Stuck from 305 s on, then six polls.
  assert.equal(result.seconds, 330);
});

test('runs as a script, also through a symbolic link', () => {
  const script = fileURLToPath(new URL('./wait-for-live-target.mjs', import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), 'live-target-gate-'));
  try {
    const link = join(directory, 'gate.mjs');
    symlinkSync(script, link);
    for (const path of [script, link]) {
      const result = spawnSync(process.execPath, [path], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stdout, /^::error::E2E_BASE_URL must be set\.$/m);
    }
  } finally {
    rmSync(directory, { recursive: true });
  }
});
