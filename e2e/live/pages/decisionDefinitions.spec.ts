import { expect, test, type Locator, type Page } from '@playwright/test';
import { createUniqueProcessIdentity } from '../helpers/processNaming.ts';
import {
  expectAppShell,
  expectManagementActions,
  expectManagementPageHeader,
  expectPagination,
  expectTableHeaders,
} from '../supports/appAssertions.ts';

test('decision definitions page shows controls, filters and table structure', async ({ page }) => {
  await page.goto('/decisions/definitions?onlyLatest=true');

  await expect(page).toHaveURL(/\/decisions\/definitions\?onlyLatest=true$/);
  await expectAppShell(page);
  await expectManagementPageHeader(page, 'Decisions');
  await expectManagementActions(page, 'Decisions');

  const table = page.getByTestId('decision-definitions-table');
  await expect(table).toBeVisible();

  await expect(
    table.getByRole('switch', { name: 'Latest version only', exact: true }),
  ).toBeChecked();
  await expect(table.getByLabel('Search', { exact: true })).toHaveValue('');
  await expect(table.getByLabel('Search', { exact: true })).toHaveAttribute(
    'placeholder',
    'Search by name or ID...',
  );

  await expectTableHeaders(table, ['KEY', 'NAME', 'DMN RESOURCE ID', 'VERSION']);
  await expectPagination(table, 10);
});

function runScopedDmn(): { definitionsId: string; xml: string } {
  const randomSuffix = Date.now().toString(36);
  const definitions = createUniqueProcessIdentity('Redeploy DRD', { scope: 'upload', randomSuffix });
  const decision = createUniqueProcessIdentity('Redeploy Decision', { scope: 'upload', randomSuffix });
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="${definitions.processId}" name="${definitions.processName}" namespace="http://camunda.org/schema/1.0/dmn">
  <decision id="${decision.processId}" name="${decision.processName}">
    <decisionTable id="DecisionTable_1">
      <input id="Input_1" label="amount">
        <inputExpression id="InputExpression_1" typeRef="number">
          <text>amount</text>
        </inputExpression>
      </input>
      <output id="Output_1" name="approved" typeRef="boolean" />
      <rule id="Rule_1">
        <inputEntry id="InputEntry_1">
          <text>&lt; 100</text>
        </inputEntry>
        <outputEntry id="OutputEntry_1">
          <text>true</text>
        </outputEntry>
      </rule>
    </decisionTable>
  </decision>
</definitions>
`;
  return { definitionsId: definitions.processId, xml };
}

async function uploadDmn(page: Page, xml: string): Promise<void> {
  await page.getByTestId('upload-button').click();
  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'redeploy.dmn',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
}

interface ListedDefinitions {
  items: { dmnResourceDefinitionId: string; version: number }[];
}

/** Clicks Refresh and returns the definitions list it loads, read to its end */
async function refreshList(page: Page): Promise<ListedDefinitions> {
  const listed = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && /\/v1\/dmn-resource-definitions\?/.test(response.url()),
  );
  await page.getByTestId('refresh-button').click();
  return (await (await listed).json()) as ListedDefinitions;
}

/**
 * Waits until the table lists `count` rows, refreshing it while it does not:
 * the table loads once and does not poll, and in a cluster that load may reach
 * a node which has not applied the deployment yet.
 */
async function expectListedAfterRefresh(page: Page, rows: Locator, count: number): Promise<void> {
  await expect(async () => {
    if ((await rows.count()) !== count) await refreshList(page);
    await expect(rows).toHaveCount(count, { timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

test('uploading the same DMN twice reports a new version, then the unchanged one', async ({ page }) => {
  const { definitionsId, xml } = runScopedDmn();
  await page.goto('/decisions/definitions?onlyLatest=true');
  const table = page.getByTestId('decision-definitions-table');
  await expect(table).toBeVisible();
  const snackbar = page.getByTestId('upload-snackbar');

  // List every version of the definition, so that a second version would show
  await table.getByRole('switch', { name: 'Latest version only', exact: true }).uncheck();
  await table.getByLabel('Search', { exact: true }).fill(definitionsId);
  const rows = table.getByRole('row').filter({ hasText: definitionsId });

  // HTTP 201: a new definition id deploys version 1
  await uploadDmn(page, xml);
  await expect(snackbar).toHaveText('DMN definition deployed as version 1', { timeout: 30_000 });
  await expect(snackbar).toHaveClass(/MuiAlert-colorSuccess/);
  await snackbar.getByRole('button', { name: 'Close' }).click();
  await expect(snackbar).toBeHidden();
  // The engine checks a redeployment against the version it can read, so wait for it to be listed
  await expectListedAfterRefresh(page, rows, 1);

  // HTTP 200: identical content reuses version 1
  await uploadDmn(page, xml);
  await expect(snackbar).toHaveText('DMN definition is unchanged; using existing version 1', {
    timeout: 30_000,
  });
  await expect(snackbar).toHaveClass(/MuiAlert-colorInfo/);

  // A list loaded after the second upload still holds version 1 only. The list itself is
  // checked: until it is rendered, the table still shows the rows of the list before
  await expect(async () => {
    const listed = await refreshList(page);
    const versions = listed.items
      .filter((definition) => definition.dmnResourceDefinitionId === definitionsId)
      .map((definition) => definition.version);
    expect(versions).toEqual([1]);
  }).toPass({ timeout: 30_000 });
  await expect(rows).toHaveCount(1);
  await expect(rows.getByTestId('cell-version')).toHaveText('v1');
});
