import { expect } from '@playwright/test';
import {
  archiveProcess,
  definition,
  deleteProcess,
  deploy,
  expectConflict,
  expectNotFound,
  expectStartRefused,
  expectStatus,
  instance,
  instanceState,
  postDeployment,
  startInstance,
  uniqueProcessId,
  versionsOf,
  waitingProcess,
  test,
} from '../helpers/archivableProcess.ts';

// Archive and delete of a process through the REST API. Both act on the whole
// process, every version of it. The row actions of the process definitions
// table call the same endpoints; these specs check what the engine does beyond
// what the table shows: refused starts, versions deployed again, invalid keys.

test('archiving a process stops every version and cancels their instances', async ({ request, startedInstances }) => {
  const processId = uniqueProcessId('archived', 'api');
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
    await expectStartRefused(request, start, startedInstances, `Starting an instance of the archived process by ${JSON.stringify(start)}`);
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
  const processId = uniqueProcessId('deleted', 'api');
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
  const processId = uniqueProcessId('redeployed', 'api');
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
