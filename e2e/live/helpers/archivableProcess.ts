import { randomUUID } from 'node:crypto';
import { expect, test as base, type APIRequestContext, type APIResponse } from '@playwright/test';
import JSONBigInt from 'json-bigint';
import { createUniqueProcessIdentity } from './processNaming.ts';

// REST API calls around archiving and deleting a process, through the UI's /v1
// proxy. The processes wait on a timer, so no job of theirs waits for a worker
// in the shared environment.
//
// Deployments, starts, archivals and deletions go to the partition leader. Every
// node answers reads from its own copy of the data, which applies a change a
// moment after the leader answered the request that made it. A read which
// follows a change therefore waits until it shows the change (`eventually`).

export type ApiError = { code: string; message: string };

/** Polls the read until the matcher accepts it, for as long as a node may lag behind the leader. */
export function eventually<T>(read: () => Promise<T>, message: string) {
  return expect.poll(read, { message, timeout: 10_000, intervals: [250, 500, 1_000] });
}

export type ProcessDefinition = {
  key: string;
  version: number;
  bpmnProcessId: string;
  versionTag?: string;
  archivedAt?: string;
};

export type ProcessInstance = { key: string; processDefinitionKey: string; state: string };

export type InstanceStart = { processDefinitionKey: string } | { bpmnProcessId: string };

const jsonBigInt = JSONBigInt({ storeAsString: true });

export const test = base.extend<{ startedInstances: string[] }>({
  // Every instance a test starts is cancelled after it while still active, so
  // that a test which fails half-way leaves nothing running in the shared
  // environment. One which cannot be read or cancelled does not keep the
  // others from being cancelled; afterwards it fails the test.
  startedInstances: async ({ request }, use) => {
    const keys: string[] = [];
    await use(keys);
    const failures: string[] = [];
    for (const key of keys) {
      try {
        await cancelIfActive(request, key);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (failures.length > 0) {
      throw new Error(`Cleaning up the started process instances failed:\n\n${failures.join('\n\n')}`);
    }
  },
});

/** A process ID no other run uses; scope tells the specs apart. */
export function uniqueProcessId(baseName: string, scope: string): string {
  return createUniqueProcessIdentity(baseName, {
    randomSuffix: randomUUID().slice(0, 8),
    scope,
  }).processId;
}

/**
 * A process whose instances wait an hour on a timer; label tells versions of
 * the same process apart, and versionTag, where given, is the version tag.
 */
export function waitingProcess(processId: string, label: string, versionTag?: string): string {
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

export function postDeployment(api: APIRequestContext, xml: string): Promise<APIResponse> {
  return api.post('/v1/process-definitions', {
    data: Buffer.from(xml),
    headers: { 'content-type': 'application/octet-stream' },
  });
}

export async function deploy(api: APIRequestContext, xml: string): Promise<string> {
  const deployed = await expectStatus<{ processDefinitionKey: string }>(
    await postDeployment(api, xml),
    201,
    'Deploying a new version',
  );
  return String(deployed.processDefinitionKey);
}

export function archiveProcess(api: APIRequestContext, key: string): Promise<APIResponse> {
  return api.post(`/v1/process-definitions/${key}/archive`);
}

export function deleteProcess(api: APIRequestContext, key: string): Promise<APIResponse> {
  return api.delete(`/v1/process-definitions/${key}`);
}

export function postInstance(api: APIRequestContext, start: InstanceStart): Promise<APIResponse> {
  // A key is spliced in as a JSON number so that it keeps its int64 precision.
  const body = 'processDefinitionKey' in start
    ? `{"processDefinitionKey":${start.processDefinitionKey}}`
    : JSON.stringify(start);
  return api.post('/v1/process-instances', {
    data: body,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Expects the start to be refused with 409. A start the engine accepts after
 * all is added to startedInstances first, so that the instance is cancelled.
 */
export async function expectStartRefused(
  api: APIRequestContext,
  start: InstanceStart,
  startedInstances: string[],
  action: string,
): Promise<void> {
  const response = await postInstance(api, start);
  if (response.status() === 201) {
    startedInstances.push(String((jsonBigInt.parse(await response.text()) as ProcessInstance).key));
  }
  await expectConflict(response, action);
}

export async function startInstance(api: APIRequestContext, start: InstanceStart): Promise<string> {
  const started = await expectStatus<ProcessInstance>(await postInstance(api, start), 201, 'Starting an instance');
  return String(started.key);
}

/** Reads the process definition, once the node which answers holds it. */
export async function definition(api: APIRequestContext, key: string): Promise<ProcessDefinition> {
  return readOnceHeld<ProcessDefinition>(api, `/v1/process-definitions/${key}`, `Reading the process definition ${key}`);
}

/** When the process definition was archived, once the node which answers shows it archived. */
export async function archivedAt(api: APIRequestContext, key: string): Promise<string> {
  let read: string | undefined;
  await eventually(async () => {
    read = (await definition(api, key)).archivedAt;
    return read;
  }, `The process definition ${key} is archived`).toBeTruthy();
  return read as string;
}

/** Expects the process definition to be deleted, once the node which answers has deleted it. */
export async function expectDefinitionDeleted(api: APIRequestContext, key: string, action: string): Promise<void> {
  let response!: APIResponse;
  await eventually(async () => {
    response = await api.get(`/v1/process-definitions/${key}`);
    return response.status();
  }, `${action}: wait until the node which answers has deleted it`).toBe(404);
  await expectNotFound(response, action);
}

export async function versionsOf(api: APIRequestContext, processId: string): Promise<ProcessDefinition[]> {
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

/** Reads the process instance, once the node which answers holds it. */
export async function instance(api: APIRequestContext, key: string): Promise<ProcessInstance> {
  const read = await readOnceHeld<ProcessInstance>(api, `/v1/process-instances/${key}`, `Reading the process instance ${key}`);
  return { ...read, processDefinitionKey: String(read.processDefinitionKey) };
}

export async function instanceState(api: APIRequestContext, key: string): Promise<string> {
  return (await instance(api, key)).state;
}

export async function cancelIfActive(api: APIRequestContext, key: string): Promise<void> {
  if (await instanceState(api, key) !== 'active') {
    return;
  }
  const cancel = await api.post(`/v1/process-instances/${key}/cancel`);
  if (cancel.status() === 409) {
    // A node which lagged behind read it active; the leader has ended it already
    await eventually(() => instanceState(api, key), `The process instance ${key} has ended`).not.toBe('active');
    return;
  }
  await expectStatus(cancel, 204, `Cancelling the process instance ${key}`);
}

/** Reads the URL once the node which answers holds what it names, and expects 200. */
async function readOnceHeld<T>(api: APIRequestContext, url: string, action: string): Promise<T> {
  let response!: APIResponse;
  await eventually(async () => {
    response = await api.get(url);
    return response.status();
  }, `${action}: wait until the node which answers holds it`).not.toBe(404);
  return expectStatus<T>(response, 200, action);
}

export async function expectStatus<T = unknown>(response: APIResponse, status: number, action: string): Promise<T> {
  const body = await response.text();
  expect(response.status(), `${action} answered ${response.status()}: ${body}`).toBe(status);
  return (body ? jsonBigInt.parse(body) : undefined) as T;
}

export async function expectConflict(response: APIResponse, action: string): Promise<void> {
  const error = await expectStatus<ApiError>(response, 409, action);
  expect(error.code).toBe('CONFLICT');
}

export async function expectNotFound(response: APIResponse, action: string): Promise<void> {
  const error = await expectStatus<ApiError>(response, 404, action);
  expect(error.code).toBe('NOT_FOUND');
}
