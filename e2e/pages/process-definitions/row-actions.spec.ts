import { test, expect, type Locator, type Page } from '@playwright/test';
import type { MockProcessDefinition } from '../../../src/mocks/data/types';
import { responseTo, waitForUrlFilters } from '../../fixtures/table-filters';

/**
 * The row actions of the process definitions table: archive and delete the
 * process a definition belongs to, every version of it.
 */

// `src/mocks/handlers/processDefinitions.ts` exposes its data to the tests
type MockWindow = {
  __mockProcessDefinitions: MockProcessDefinition[];
  __mockProcessDefinitionReadLag: { listingsBehindNextChange: number };
};

// The mock process `forked-flow` has an active instance
const FORKED_FLOW = 'forked-flow';
// A process deployed during a test, with two versions and no instance
const UNUSED_PROCESS = 'Unused_Process';
const UNUSED_KEYS = ['3000000000000009101', '3000000000000009102'];
// Processes deployed during a test, one more than a page holds, without instances
const PAGED_PROCESS = 'Paged_Process';
const PAGED_PROCESS_COUNT = 11;
const PAGED_FIRST_KEY = '3000000000000009200';

test.describe('Process definition row actions', () => {
  test('archives the process after confirmation', async ({ page }) => {
    await openDefinitions(page, FORKED_FLOW);
    const row = definitionRows(page, FORKED_FLOW);
    await expect(row.getByTestId('process-archived-chip')).toHaveCount(0);
    await expect(activeCount(row)).not.toHaveText('0');

    const dialog = await chooseRowAction(page, FORKED_FLOW, 'Archive');
    await expect(dialog.getByRole('heading', { name: 'Archive process' })).toBeVisible();
    await expect(dialog).toContainText(`Archive the process ${FORKED_FLOW} with every version of it?`);
    await expect(dialog).toContainText('its running instances are cancelled');
    const archive = page.waitForRequest(
      (request) => request.method() === 'POST' && request.url().endsWith('/v1/process-definitions/3000000000000000012/archive'),
    );
    await dialog.getByRole('button', { name: 'Archive' }).click();
    await archive;

    await expect(page.getByRole('alert').filter({ hasText: `Process ${FORKED_FLOW} archived` })).toBeVisible();
    await expect(row.getByTestId('process-archived-chip')).toHaveText('Archived');
    // Its running instances are cancelled
    await expect(activeCount(row)).toHaveText('0');
    await expect(page).toHaveURL(/\/processes\/definitions/);
  });

  test('sends nothing when the confirmation is cancelled', async ({ page }) => {
    await openDefinitions(page, FORKED_FLOW);
    const changes: string[] = [];
    page.on('request', (request) => {
      if (['POST', 'DELETE'].includes(request.method())) changes.push(`${request.method()} ${request.url()}`);
    });

    for (const action of ['Archive', 'Delete'] as const) {
      const dialog = await chooseRowAction(page, FORKED_FLOW, action);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
    }

    expect(changes).toEqual([]);
    await expect(definitionRows(page, FORKED_FLOW).getByTestId('process-archived-chip')).toHaveCount(0);
  });

  test('shows why a process with instances is not deleted', async ({ page }) => {
    await openDefinitions(page, FORKED_FLOW);

    const dialog = await chooseRowAction(page, FORKED_FLOW, 'Delete');
    await expect(dialog.getByRole('heading', { name: 'Delete process' })).toBeVisible();
    await expect(dialog).toContainText(`Delete the process ${FORKED_FLOW} with every version of it?`);
    await dialog.getByRole('button', { name: 'Delete' }).click();

    await expect(
      page.getByRole('alert').filter({
        hasText: `Process ${FORKED_FLOW} was not deleted: process definition 3000000000000000012 (${FORKED_FLOW}) has process instances`,
      }),
    ).toBeVisible();
    await expect(definitionRows(page, FORKED_FLOW)).toHaveCount(1);
  });

  test('shows the archived process although the first reads after archiving are behind', async ({ page }) => {
    await openDefinitions(page, FORKED_FLOW);
    await lagListingsBehindNextChange(page, 2);

    const dialog = await chooseRowAction(page, FORKED_FLOW, 'Archive');
    await dialog.getByRole('button', { name: 'Archive' }).click();

    await expect(page.getByRole('alert').filter({ hasText: `Process ${FORKED_FLOW} archived` })).toBeVisible();
    await expect(definitionRows(page, FORKED_FLOW).getByTestId('process-archived-chip')).toHaveText('Archived');
  });

  test('removes the deleted process although the first reads after deleting are behind', async ({ page }) => {
    await openDefinitions(page, UNUSED_PROCESS);
    await addVersions(page, UNUSED_PROCESS, UNUSED_KEYS.slice(0, 1));
    await expect(definitionRows(page, UNUSED_PROCESS)).toHaveCount(1);
    await lagListingsBehindNextChange(page, 2);

    const dialog = await chooseRowAction(page, UNUSED_PROCESS, 'Delete');
    await dialog.getByRole('button', { name: 'Delete' }).click();

    await expect(page.getByRole('alert').filter({ hasText: `Process ${UNUSED_PROCESS} deleted` })).toBeVisible();
    await expect(definitionRows(page, UNUSED_PROCESS)).toHaveCount(0);
  });

  test('deletes a process without instances with every version', async ({ page }) => {
    await openDefinitions(page, UNUSED_PROCESS, { onlyLatest: false });
    await addVersions(page, UNUSED_PROCESS, UNUSED_KEYS);
    await expect(definitionRows(page, UNUSED_PROCESS)).toHaveCount(2);

    // Picked on the first version, it deletes the second one too
    const dialog = await chooseRowAction(page, UNUSED_PROCESS, 'Delete', 1);
    const deletion = page.waitForRequest(
      (request) => request.method() === 'DELETE' && request.url().endsWith(`/v1/process-definitions/${UNUSED_KEYS[0]}`),
    );
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await deletion;

    await expect(page.getByRole('alert').filter({ hasText: `Process ${UNUSED_PROCESS} deleted` })).toBeVisible();
    await expect(definitionRows(page, UNUSED_PROCESS)).toHaveCount(0);
  });

  test('shows the previous page once the only row of the last page is deleted', async ({ page }) => {
    await openDefinitions(page, PAGED_PROCESS);
    await page.evaluate(
      ({ processId, count, firstKey }) => {
        const definitions = (window as unknown as MockWindow).__mockProcessDefinitions;
        for (let n = 1; n <= count; n += 1) {
          const id = `${processId}_${String(n).padStart(2, '0')}`;
          definitions.push({
            ...definitions[0],
            key: `${BigInt(firstKey) + BigInt(n)}`,
            version: 1,
            bpmnProcessId: id,
            bpmnProcessName: id,
            versionTag: undefined,
          });
        }
      },
      { processId: PAGED_PROCESS, count: PAGED_PROCESS_COUNT, firstKey: PAGED_FIRST_KEY },
    );
    await page.getByTestId('refresh-button').click();
    const rows = page.getByTestId('process-definitions-table').locator('tbody tr');
    await expect(rows).toHaveCount(10);

    await page.getByRole('button', { name: 'Go to page 2' }).click();
    const lastProcess = `${PAGED_PROCESS}_${PAGED_PROCESS_COUNT}`;
    await expect(definitionRows(page, lastProcess)).toHaveCount(1);
    await expect(rows).toHaveCount(1);
    const dialog = await chooseRowAction(page, lastProcess, 'Delete');
    await dialog.getByRole('button', { name: 'Delete' }).click();

    await expect(page.getByRole('alert').filter({ hasText: `Process ${lastProcess} deleted` })).toBeVisible();
    await expect(rows).toHaveCount(10);
    await expect(page.getByRole('button', { name: 'page 1', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('button', { name: 'Go to page 2' })).toHaveCount(0);
  });
});

/** Opens the process definitions and filters them down to those of the process. */
async function openDefinitions(page: Page, processId: string, { onlyLatest = true } = {}) {
  await page.goto('/processes/definitions');
  const table = page.getByTestId('process-definitions-table');
  await expect(table).toBeVisible();
  if (!onlyLatest) {
    await table.getByRole('switch', { name: 'Show only latest versions', exact: true }).click();
    await waitForUrlFilters(page, { onlyLatest: 'false' });
  }
  const filtered = responseTo(page, '/v1/process-definitions', { search: processId });
  await table.getByLabel('Search', { exact: true }).fill(processId);
  await filtered;
  await waitForUrlFilters(page, { search: processId });
}

/** Deploys versions of the process in the mocks, one for each key, and reads the table again. */
async function addVersions(page: Page, processId: string, keys: string[]) {
  await page.evaluate(
    ({ processId, keys }) => {
      const definitions = (window as unknown as MockWindow).__mockProcessDefinitions;
      keys.forEach((key, index) => {
        definitions.push({
          ...definitions[0],
          key,
          version: index + 1,
          bpmnProcessId: processId,
          bpmnProcessName: processId,
          versionTag: undefined,
        });
      });
    },
    { processId, keys },
  );
  await page.getByTestId('refresh-button').click();
}

/**
 * Makes the mocks answer as a node which has not applied the next archival or
 * deletion yet: that many listings after it still show the definitions as before.
 */
async function lagListingsBehindNextChange(page: Page, listings: number) {
  await page.evaluate((listings) => {
    (window as unknown as MockWindow).__mockProcessDefinitionReadLag.listingsBehindNextChange = listings;
  }, listings);
}

function definitionRows(page: Page, processId: string): Locator {
  return page
    .getByTestId('process-definitions-table')
    .locator('tbody tr')
    .filter({ has: page.getByRole('cell', { name: processId, exact: true }) });
}

function activeCount(row: Locator): Locator {
  return row.getByTestId('cell-instanceCounts.active');
}

/** Picks the action from the menu of the row of that version and returns the confirmation it opens. */
async function chooseRowAction(page: Page, processId: string, action: 'Archive' | 'Delete', version?: number) {
  const rows = definitionRows(page, processId);
  const row = version === undefined
    ? rows
    : rows.filter({ has: page.getByTestId('version-pill').getByText(`v${version}`, { exact: true }) });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Row actions' }).click();
  await page.getByRole('menuitem', { name: action }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}
