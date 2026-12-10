import axios from 'axios';
import { createDmnResourceDefinition, getDmnResourceDefinition } from './generated-api';
import type { DmnResourceDefinitionDetail } from './generated-api/schemas';

/**
 * What a deployment did: `created` deployed a new version (HTTP 201),
 * `unchanged` found the latest version of the same definition id identical
 * and reused it (HTTP 200).
 */
export type DeploymentOutcome = 'created' | 'unchanged';

export interface DmnDeploymentResult {
  /** The key of the new version, or of the reused one. */
  key: string;
  outcome: DeploymentOutcome;
  /** The deployed definition; missing when it could not be read back in time. */
  definition?: DmnResourceDefinitionDetail;
}

/** How long the read-back of a deployed definition may take in all, so that the feedback does not wait on it */
const READ_BACK_TIMEOUT_MS = 3000;
/** The pause between read-backs which found nothing */
const READ_BACK_RETRY_MS = 250;

const isNotFound = (error: unknown) => axios.isAxiosError(error) && error.response?.status === 404;

/**
 * Reads the deployed definition back, for its version. In a cluster the node
 * answering may serve reads from a replica which applies the deployment a
 * little later, so a 404 is retried until the time is up; any other failure
 * ends the read-back at once.
 */
const readBack = async (key: string, signal: AbortSignal): Promise<DmnResourceDefinitionDetail | undefined> => {
  while (!signal.aborted) {
    try {
      return await getDmnResourceDefinition(key, undefined, signal);
    } catch (error) {
      if (!isNotFound(error)) return undefined;
    }
    await new Promise((resolve) => setTimeout(resolve, READ_BACK_RETRY_MS));
  }
  return undefined;
};

/**
 * The read-back, given up once its time is up. The signal alone ends only a
 * request in flight, not the token renewal a 401 makes it wait for.
 */
const readBackInTime = (key: string): Promise<DmnResourceDefinitionDetail | undefined> => {
  const signal = AbortSignal.timeout(READ_BACK_TIMEOUT_MS);
  const timeUp = new Promise<undefined>((resolve) => {
    signal.addEventListener('abort', () => resolve(undefined), { once: true });
  });
  return Promise.race([readBack(key, signal), timeUp]);
};

/**
 * Deploys a DMN resource and reads back the definition it resolved to, for
 * its version. Rejects like the API call when the deployment fails.
 */
export const deployDmnResourceDefinition = async (body: Blob): Promise<DmnDeploymentResult> => {
  const { data, status } = await createDmnResourceDefinition(body);
  const key = data.dmnResourceDefinitionKey;
  const outcome: DeploymentOutcome = status === 200 ? 'unchanged' : 'created';
  return { key, outcome, definition: await readBackInTime(key) };
};
