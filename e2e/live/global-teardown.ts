import { request, type FullConfig } from '@playwright/test';
import { cancelInstancesLeftByRun } from './helpers/leftoverInstances.ts';
import { liveBaseURL } from './helpers/liveEnvironment.ts';
import { getProcessRunPrefix } from './helpers/processNaming.ts';

/**
 * Cancels the instances the run left active in the target, whether its tests
 * passed or failed. A user task or a job that nobody completes would wait in
 * the shared environment for good and keep its job alerts firing.
 */
export default async function globalTeardown(config: FullConfig): Promise<void> {
  const api = await request.newContext({ baseURL: liveBaseURL(config) });
  try {
    const cancelled = await cancelInstancesLeftByRun(api, getProcessRunPrefix());
    console.log(`[globalTeardown] Cancelled ${cancelled} process instances the run left active.`);
  } finally {
    await api.dispose();
  }
}
