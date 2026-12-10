import { expect } from '@playwright/test';
import {
  archivedAt,
  archiveProcess,
  definition,
  deleteProcess,
  deploy,
  eventually,
  expectConflict,
  expectDefinitionDeleted,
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
  await eventually(() => versionsOf(request, processId), 'no version of a process which has instances is deleted').toHaveLength(2);
  startedInstances.push(await startInstance(request, { processDefinitionKey: secondKey }));

  await expectStatus(await archiveProcess(request, firstKey), 204, 'Archiving by the key of the first version');

  for (const instanceKey of startedInstances) {
    await eventually(() => instanceState(request, instanceKey), 'the running instance of every version is cancelled').toBe('terminated');
  }
  const firstArchivedAt = await archivedAt(request, secondKey);
  await archivedAt(request, firstKey);
  await eventually(
    async () => (await versionsOf(request, processId)).map((version) => ({ key: version.key, archived: Boolean(version.archivedAt) })),
    'archived versions are still listed',
  ).toEqual([{ key: firstKey, archived: true }, { key: secondKey, archived: true }]);

  for (const start of [{ processDefinitionKey: firstKey }, { processDefinitionKey: secondKey }, { bpmnProcessId: processId }]) {
    await expectStartRefused(request, start, startedInstances, `Starting an instance of the archived process by ${JSON.stringify(start)}`);
  }
  await expectConflict(await deleteProcess(request, firstKey), 'Deleting an archived process which keeps its terminated instances');

  await expectStatus(await archiveProcess(request, secondKey), 204, 'Archiving the process again');
  expect(await archivedAt(request, secondKey), 'archiving again keeps the moment of the first archival').toBe(firstArchivedAt);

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
    await expectDefinitionDeleted(request, key, `Reading the deleted version ${key}`);
  }
  await eventually(() => versionsOf(request, processId), 'no version of the deleted process is listed').toEqual([]);
  await expectNotFound(await deleteProcess(request, keys[0]), 'Deleting the deleted process again');
});

test('a deleted process deployed again gets new versions', async ({ request }) => {
  const processId = uniqueProcessId('redeployed', 'api');
  const deletedKey = await deploy(request, waitingProcess(processId, 'version 1', '1.0'));
  await expectStatus(await deleteProcess(request, deletedKey), 204, 'Deleting the process');

  const sameContentKey = await deploy(request, waitingProcess(processId, 'version 1', '1.0'));
  expect(sameContentKey, 'the content of the deleted version is a new version').not.toBe(deletedKey);
  await expectDefinitionDeleted(request, deletedKey, 'Reading the deleted version');
  await eventually(
    async () => (await versionsOf(request, processId)).map((version) => version.version),
    'the version numbers continue after the deleted one',
  ).toEqual([2]);

  await expectStatus(await deleteProcess(request, sameContentKey), 204, 'Deleting the process again');
  const retaggedKey = await deploy(request, waitingProcess(processId, 'changed', '1.0'));
  await eventually(
    async () => (await versionsOf(request, processId)).map((version) => ({ key: version.key, versionTag: version.versionTag })),
    'the version tag of a deleted version takes other content',
  ).toEqual([{ key: retaggedKey, versionTag: '1.0' }]);
});

test('archive and delete do not find an unknown key and refuse an invalid one', async ({ request }) => {
  for (const [key, status] of [['999999999', 404], ['0', 400]] as const) {
    await expectStatus(await archiveProcess(request, key), status, `Archiving the key ${key}`);
    await expectStatus(await deleteProcess(request, key), status, `Deleting the key ${key}`);
  }
});
