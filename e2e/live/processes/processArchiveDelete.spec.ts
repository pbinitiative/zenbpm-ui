import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  deploy,
  eventually,
  instanceState,
  startInstance,
  test,
  uniqueProcessId,
  versionsOf,
  waitingProcess,
} from '../helpers/archivableProcess.ts';

// Archive and delete of a process from the row menu of the process definitions
// table. Both act on every version of the process; the API checks what the
// table does not show.

test('archiving a process from its row stops every version and cancels their instances', async ({
  page,
  request,
  startedInstances,
}) => {
  const processId = uniqueProcessId('archived', 'ui');
  const firstKey = await deploy(request, waitingProcess(processId, 'version 1'));
  await deploy(request, waitingProcess(processId, 'version 2'));
  const instanceKey = await startInstance(request, { processDefinitionKey: firstKey });
  startedInstances.push(instanceKey);

  await openDefinitionsOf(page, request, processId, 2);
  const row = definitionRow(page, processId);
  await expect(row.getByTestId('process-archived-chip')).toHaveCount(0);

  // Picked on the latest version, it archives the first one as well
  const dialog = await chooseRowAction(page, row, 'Archive');
  await expect(dialog).toContainText(`Archive the process ${processId} with every version of it?`);
  await dialog.getByRole('button', { name: 'Archive' }).click();

  await expect(page.getByRole('alert').filter({ hasText: `Process ${processId} archived` })).toBeVisible();
  await expect(row.getByTestId('process-archived-chip')).toBeVisible();
  await eventually(() => instanceState(request, instanceKey), 'the running instance of the first version is cancelled').toBe('terminated');
  await eventually(
    async () => (await versionsOf(request, processId)).map((version) => Boolean(version.archivedAt)),
    'archived versions are still listed, every one archived',
  ).toEqual([true, true]);
});

test('deleting a process from its row deletes every version', async ({ page, request }) => {
  const processId = uniqueProcessId('deleted', 'ui');
  await deploy(request, waitingProcess(processId, 'version 1'));
  await deploy(request, waitingProcess(processId, 'version 2'));

  await openDefinitionsOf(page, request, processId, 2);
  const dialog = await chooseRowAction(page, definitionRow(page, processId), 'Delete');
  await expect(dialog).toContainText(`Delete the process ${processId} with every version of it?`);
  await dialog.getByRole('button', { name: 'Delete' }).click();

  await expect(page.getByRole('alert').filter({ hasText: `Process ${processId} deleted` })).toBeVisible();
  await expect(definitionRow(page, processId)).toHaveCount(0);
  await eventually(() => versionsOf(request, processId), 'no version of the deleted process is listed').toEqual([]);
});

test('deleting a process with an instance from its row shows why it is not deleted', async ({
  page,
  request,
  startedInstances,
}) => {
  const processId = uniqueProcessId('kept', 'ui');
  const key = await deploy(request, waitingProcess(processId, 'version 1'));
  startedInstances.push(await startInstance(request, { processDefinitionKey: key }));

  await openDefinitionsOf(page, request, processId, 1);
  const dialog = await chooseRowAction(page, definitionRow(page, processId), 'Delete');
  await dialog.getByRole('button', { name: 'Delete' }).click();

  const refusal = page.getByRole('alert').filter({ hasText: `Process ${processId} was not deleted:` });
  await expect(refusal).toContainText('has process instances');
  await expect(definitionRow(page, processId)).toHaveCount(1);
  await eventually(() => versionsOf(request, processId), 'a process with an instance keeps its versions').toHaveLength(1);
});

/**
 * Opens the latest versions of the process definitions, filtered down to those
 * of the process, once the API lists the versions deployed.
 */
async function openDefinitionsOf(page: Page, request: APIRequestContext, processId: string, versions: number): Promise<void> {
  await eventually(() => versionsOf(request, processId), `the ${versions} deployed versions are listed`).toHaveLength(versions);
  await page.goto('/processes/definitions');
  const table = page.getByTestId('process-definitions-table');
  await expect(table).toBeVisible();
  const filtered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/v1/process-definitions' && url.searchParams.get('search') === processId;
  });
  await table.getByLabel('Search', { exact: true }).fill(processId);
  await filtered;
}

function definitionRow(page: Page, processId: string): Locator {
  return page
    .getByTestId('process-definitions-table')
    .locator('tbody tr')
    .filter({ has: page.getByRole('cell', { name: processId, exact: true }) });
}

/** Picks the action from the menu of the row and returns the confirmation it opens. */
async function chooseRowAction(page: Page, row: Locator, action: 'Archive' | 'Delete'): Promise<Locator> {
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Row actions' }).click();
  await page.getByRole('menuitem', { name: action }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}
