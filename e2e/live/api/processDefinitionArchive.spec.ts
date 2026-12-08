import { randomUUID } from 'node:crypto';
import { expect, test as base, type APIRequestContext, type APIResponse } from '@playwright/test';
import JSONBigInt from 'json-bigint';
import { createUniqueProcessIdentity } from '../helpers/processNaming.ts';

// Archive and delete of a process through the REST API, which the UI offers no
// action for yet. Both act on the whole process, every version of it. The
// processes wait on a timer, so no job of theirs waits for a worker in the
// shared environment.

type ApiError = { code: string; message: string };

type ProcessDefinition = {
  key: string;
  version: number;
  bpmnProcessId: string;
  versionTag?: string;
  archivedAt?: string;
};

type ProcessInstance = { key: string; processDefinitionKey: string; state: string };

type InstanceStart = { processDefinitionKey: string } | { bpmnProcessId: string };

const jsonBigInt = JSONBigInt({ storeAsString: true });

const test = base.extend<{ startedInstances: string[] }>({
  // Every instance a test starts is cancelled after it while still active, so
  // that a test which fails half-way leaves nothing running in the shared
  // environment. A refused cancel fails the test.
  startedInstances: async ({ request }, use) => {
    const keys: string[] = [];
    await use(keys);
    for (const key of keys) {
      await cancelIfActive(request, key);
    }
  },
});

test('archiving a process stops every version and cancels their instances', async ({ request, startedInstances }) => {
  const processId = uniqueProcessId('archived');
  const firstKey = await deploy(request, waitingProcess(processId, 'version 1'));
  const secondKey = await deploy(request, waitingProcess(processId, 'version 2'));
  startedInstances.push(await startInstance(request, { processDefinitionKey: firstKey }));

  await expectConflict(await deleteProcess(request, secondKey), 'Deleting a process with an instance of another version');
  expect(await versionsOf(request, processId), 'no version of a process which has instances is deleted').toHaveLength(2);
  startedInstances.push(await startInstance(request, { processDefinitionKey: secondKey }));

  await expectStatus(await archiveProcess(request, firstKey), 204, 'Archiving by the key of the first version');

  for (const instanceKey of startedInstances) {
    expect(await instanceState(request, instanceKey), 'the running instance of every version is cancelled').toBe('terminated');
  }
  const archivedAt = (await definition(request, secondKey)).archivedAt;
  expect(archivedAt, 'every version carries the moment it was archived').toBeTruthy();
  expect((await definition(request, firstKey)).archivedAt).toBeTruthy();
  const versions = await versionsOf(request, processId);
  expect(versions.map((version) => version.key), 'archived versions are still listed').toEqual([firstKey, secondKey]);
  expect(versions.every((version) => version.archivedAt)).toBe(true);

  for (const start of [{ processDefinitionKey: firstKey }, { processDefinitionKey: secondKey }, { bpmnProcessId: processId }]) {
    await expectConflict(await postInstance(request, start), `Starting an instance of the archived process by ${JSON.stringify(start)}`);
  }
  await expectConflict(await deleteProcess(request, firstKey), 'Deleting an archived process which keeps its terminated instances');

  await expectStatus(await archiveProcess(request, secondKey), 204, 'Archiving the process again');
  expect((await definition(request, secondKey)).archivedAt, 'archiving again keeps the moment of the first archival').toBe(archivedAt);

  await expectConflict(await postDeployment(request, waitingProcess(processId, 'version 2')), 'Deploying the content of an archived version again');

  const thirdKey = await deploy(request, waitingProcess(processId, 'version 3'));
  expect((await definition(request, thirdKey)).archivedAt, 'changed content is a new version, which is not archived').toBeFalsy();
  const newInstanceKey = await startInstance(request, { bpmnProcessId: processId });
  startedInstances.push(newInstanceKey);
  expect((await instance(request, newInstanceKey)).processDefinitionKey, 'the new version starts instances').toBe(thirdKey);
});

test('a process without instances is deleted with every version', async ({ request }) => {
  const processId = uniqueProcessId('deleted');
  const keys = [
    await deploy(request, waitingProcess(processId, 'version 1')),
    await deploy(request, waitingProcess(processId, 'version 2')),
  ];

  await expectStatus(await deleteProcess(request, keys[1]), 204, 'Deleting by the key of the latest version');

  for (const key of keys) {
    await expectNotFound(await request.get(`/v1/process-definitions/${key}`), `Reading the deleted version ${key}`);
  }
  expect(await versionsOf(request, processId), 'no version of the deleted process is listed').toEqual([]);
  await expectNotFound(await deleteProcess(request, keys[0]), 'Deleting the deleted process again');
});

test('a deleted process deployed again gets new versions', async ({ request }) => {
  const processId = uniqueProcessId('redeployed');
  const deletedKey = await deploy(request, waitingProcess(processId, 'version 1', '1.0'));
  await expectStatus(await deleteProcess(request, deletedKey), 204, 'Deleting the process');

  const sameContentKey = await deploy(request, waitingProcess(processId, 'version 1', '1.0'));
  expect(sameContentKey, 'the content of the deleted version is a new version').not.toBe(deletedKey);
  await expectNotFound(await request.get(`/v1/process-definitions/${deletedKey}`), 'Reading the deleted version');
  expect(
    (await versionsOf(request, processId)).map((version) => version.version),
    'the version numbers continue after the deleted one',
  ).toEqual([2]);

  await expectStatus(await deleteProcess(request, sameContentKey), 204, 'Deleting the process again');
  const retaggedKey = await deploy(request, waitingProcess(processId, 'changed', '1.0'));
  const versions = await versionsOf(request, processId);
  expect(
    versions.map((version) => ({ key: version.key, versionTag: version.versionTag })),
    'the version tag of a deleted version takes other content',
  ).toEqual([{ key: retaggedKey, versionTag: '1.0' }]);
});

test('archive and delete do not find an unknown key and refuse an invalid one', async ({ request }) => {
  for (const [key, status] of [['999999999', 404], ['0', 400]] as const) {
    await expectStatus(await archiveProcess(request, key), status, `Archiving the key ${key}`);
    await expectStatus(await deleteProcess(request, key), status, `Deleting the key ${key}`);
  }
});

function uniqueProcessId(baseName: string): string {
  return createUniqueProcessIdentity(baseName, {
    randomSuffix: randomUUID().slice(0, 8),
    scope: 'api',
  }).processId;
}

/**
 * A process whose instances wait an hour on a timer; label tells versions of
 * the same process apart, and versionTag, where given, is the version tag.
 */
function waitingProcess(processId: string, label: string, versionTag?: string): string {
  const extension = versionTag
    ? `<bpmn:extensionElements><zenbpm:versionTag value="${versionTag}" /></bpmn:extensionElements>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:zenbpm="http://zenbpm.pbinitiative.org/1.0" id="definitions_${processId}" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${processId}" name="${processId} ${label}" isExecutable="true">${extension}
    <bpmn:startEvent id="start"><bpmn:outgoing>to_wait</bpmn:outgoing></bpmn:startEvent>
    <bpmn:intermediateCatchEvent id="wait">
      <bpmn:incoming>to_wait</bpmn:incoming>
      <bpmn:outgoing>to_end</bpmn:outgoing>
      <bpmn:timerEventDefinition><bpmn:timeDuration xsi:type="bpmn:tFormalExpression">PT1H</bpmn:timeDuration></bpmn:timerEventDefinition>
    </bpmn:intermediateCatchEvent>
    <bpmn:endEvent id="end"><bpmn:incoming>to_end</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="to_wait" sourceRef="start" targetRef="wait" />
    <bpmn:sequenceFlow id="to_end" sourceRef="wait" targetRef="end" />
  </bpmn:process>
</bpmn:definitions>`;
}

function postDeployment(api: APIRequestContext, xml: string): Promise<APIResponse> {
  return api.post('/v1/process-definitions', {
    data: Buffer.from(xml),
    headers: { 'content-type': 'application/octet-stream' },
  });
}

async function deploy(api: APIRequestContext, xml: string): Promise<string> {
  const deployed = await expectStatus<{ processDefinitionKey: string }>(
    await postDeployment(api, xml),
    201,
    'Deploying a new version',
  );
  return String(deployed.processDefinitionKey);
}

function archiveProcess(api: APIRequestContext, key: string): Promise<APIResponse> {
  return api.post(`/v1/process-definitions/${key}/archive`);
}

function deleteProcess(api: APIRequestContext, key: string): Promise<APIResponse> {
  return api.delete(`/v1/process-definitions/${key}`);
}

function postInstance(api: APIRequestContext, start: InstanceStart): Promise<APIResponse> {
  // A key is spliced in as a JSON number so that it keeps its int64 precision.
  const body = 'processDefinitionKey' in start
    ? `{"processDefinitionKey":${start.processDefinitionKey}}`
    : JSON.stringify(start);
  return api.post('/v1/process-instances', {
    data: body,
    headers: { 'content-type': 'application/json' },
  });
}

async function startInstance(api: APIRequestContext, start: InstanceStart): Promise<string> {
  const started = await expectStatus<ProcessInstance>(await postInstance(api, start), 201, 'Starting an instance');
  return String(started.key);
}

async function definition(api: APIRequestContext, key: string): Promise<ProcessDefinition> {
  return expectStatus<ProcessDefinition>(
    await api.get(`/v1/process-definitions/${key}`),
    200,
    `Reading the process definition ${key}`,
  );
}

async function versionsOf(api: APIRequestContext, processId: string): Promise<ProcessDefinition[]> {
  const query = new URLSearchParams({
    bpmnProcessId: processId,
    onlyLatest: 'false',
    sortBy: 'version',
    sortOrder: 'asc',
    size: '10',
  });
  const page = await expectStatus<{ items: ProcessDefinition[] }>(
    await api.get(`/v1/process-definitions?${query.toString()}`),
    200,
    `Listing the versions of ${processId}`,
  );
  return page.items.map((version) => ({ ...version, key: String(version.key) }));
}

async function instance(api: APIRequestContext, key: string): Promise<ProcessInstance> {
  const read = await expectStatus<ProcessInstance>(
    await api.get(`/v1/process-instances/${key}`),
    200,
    `Reading the process instance ${key}`,
  );
  return { ...read, processDefinitionKey: String(read.processDefinitionKey) };
}

async function instanceState(api: APIRequestContext, key: string): Promise<string> {
  return (await instance(api, key)).state;
}

async function cancelIfActive(api: APIRequestContext, key: string): Promise<void> {
  if (await instanceState(api, key) !== 'active') {
    return;
  }
  await expectStatus(await api.post(`/v1/process-instances/${key}/cancel`), 204, `Cancelling the process instance ${key}`);
}

async function expectStatus<T = unknown>(response: APIResponse, status: number, action: string): Promise<T> {
  const body = await response.text();
  expect(response.status(), `${action} answered ${response.status()}: ${body}`).toBe(status);
  return (body ? jsonBigInt.parse(body) : undefined) as T;
}

async function expectConflict(response: APIResponse, action: string): Promise<void> {
  const error = await expectStatus<ApiError>(response, 409, action);
  expect(error.code).toBe('CONFLICT');
}

async function expectNotFound(response: APIResponse, action: string): Promise<void> {
  const error = await expectStatus<ApiError>(response, 404, action);
  expect(error.code).toBe('NOT_FOUND');
}
