import type { APIRequestContext } from '@playwright/test';
import JSONBigInt from 'json-bigint';
import { runProcessIdPrefix } from './processNaming.ts';

const parseWithKeys = JSONBigInt({ storeAsString: true });

const INSTANCES_PATH = '/v1/process-instances';
// The most instances the engine answers per partition and page.
const PAGE_SIZE = 100;
// A sweep pages through every active instance of the target. It can miss one of
// the run's instances when instances of others end meanwhile, so the next sweep
// looks again.
const MAX_SWEEPS = 3;

type ActiveInstance = {
  key: string;
  bpmnProcessId: string;
  parentProcessInstanceKey?: string;
};

type InstancePage = {
  partitions: { items?: ActiveInstance[]; totalCount: number }[];
};

/**
 * Cancels every instance of the run's processes that is still active, so that
 * the run leaves no user task or job waiting in the target for nobody. Answers
 * how many it cancelled, and throws when an instance stays active.
 */
export async function cancelInstancesLeftByRun(
  api: APIRequestContext,
  runPrefix: string,
): Promise<number> {
  let cancelled = 0;
  for (let sweep = 0; ; sweep++) {
    const leftovers = await activeInstancesOfRun(api, runPrefix);
    if (leftovers.length === 0) {
      return cancelled;
    }
    if (sweep === MAX_SWEEPS) {
      const keys = leftovers.map((instance) => instance.key).join(', ');
      throw new Error(`Process instances of the run are still active after ${MAX_SWEEPS} sweeps: ${keys}`);
    }
    for (const instance of outermost(leftovers)) {
      if (await cancelInstance(api, instance.key)) {
        cancelled += 1;
      }
    }
  }
}

async function activeInstancesOfRun(api: APIRequestContext, runPrefix: string): Promise<ActiveInstance[]> {
  const processIdPrefix = runProcessIdPrefix(runPrefix);
  const instances: ActiveInstance[] = [];
  for (let page = 1; ; page++) {
    const { partitions } = await readActiveInstances(api, page);
    instances.push(...partitions.flatMap((partition) => partition.items ?? []));
    if (!partitions.some((partition) => partition.totalCount > page * PAGE_SIZE)) {
      return instances.filter((instance) => instance.bpmnProcessId.startsWith(processIdPrefix));
    }
  }
}

async function readActiveInstances(api: APIRequestContext, page: number): Promise<InstancePage> {
  const response = await api.get(INSTANCES_PATH, { params: { state: 'active', page, size: PAGE_SIZE } });
  if (!response.ok()) {
    throw new Error(`GET ${INSTANCES_PATH} returned ${response.status()}: ${await response.text()}`);
  }
  return parseWithKeys.parse(await response.text()) as InstancePage;
}

/** The instances whose parent is not among them: cancelling a parent ends its children with it. */
function outermost(instances: ActiveInstance[]): ActiveInstance[] {
  const keys = new Set(instances.map((instance) => instance.key));
  return instances.filter(
    (instance) => !instance.parentProcessInstanceKey || !keys.has(instance.parentProcessInstanceKey),
  );
}

/**
 * Answers whether it cancelled the instance. One that ended in the meantime is
 * not an error. A refused cancel is only reported: the next sweep tries again.
 */
async function cancelInstance(api: APIRequestContext, key: string): Promise<boolean> {
  const path = `${INSTANCES_PATH}/${key}/cancel`;
  const response = await api.post(path);
  if (response.ok()) {
    return true;
  }
  if (response.status() !== 404 && response.status() !== 409) {
    console.warn(`[globalTeardown] POST ${path} returned ${response.status()}: ${await response.text()}`);
  }
  return false;
}
