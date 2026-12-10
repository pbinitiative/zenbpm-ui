import { test, expect, type Page } from '@playwright/test';
import { nextMockDecisionDefinitionKey, storedDmn } from '../../fixtures/decision-definitions';
import { failMockRequests } from '../../fixtures/version-history';

// Uploading DMN tells a new version (HTTP 201) from an unchanged one the
// engine reused (HTTP 200). The mock deploy handler in
// `src/mocks/handlers/decisionDefinitions.ts` compares content closely after
// the engine and refuses what is no XML or has no definitions id, but does not
// check the decisions themselves.

const newDmn = (definitionsId: string) => `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="${definitionsId}" name="Upload Test" namespace="http://camunda.org/schema/1.0/dmn">
  <decision id="upload_test_decision" name="Upload Test Decision">
    <literalExpression id="LiteralExpression_1">
      <text>"ok"</text>
    </literalExpression>
  </decision>
</definitions>
`;

/** drd_sports v2, the latest version of drd_sports in the mocks */
const SPORTS_V2_KEY = '4000000000000000002';

const upload = async (page: Page, xml: string) => {
  await page.getByTestId('upload-button').click();
  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'upload-test.dmn',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
};

const snackbar = (page: Page) => page.getByTestId('upload-snackbar');

/** Closes the snackbar so that the next upload's message is a fresh one */
const closeSnackbar = async (page: Page) => {
  await snackbar(page).getByRole('button', { name: 'Close' }).click();
  await expect(snackbar(page)).toBeHidden();
};

test.describe('Decisions Page - DMN upload feedback', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/decisions/definitions');
    await expect(page.getByTestId('decision-definitions-table')).toBeVisible({ timeout: 10000 });
    await page.waitForFunction(() => '__mockFailures' in window);
  });

  test('reports an unchanged definition as reusing the existing version', async ({ page }) => {
    await upload(page, await storedDmn(page, SPORTS_V2_KEY));

    await expect(snackbar(page)).toHaveText('DMN definition is unchanged; using existing version 2');
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorInfo/);
  });

  test('reports a new definition as deployed with its version', async ({ page }) => {
    await upload(page, newDmn('upload_test_new'));

    await expect(snackbar(page)).toHaveText('DMN definition deployed as version 1');
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorSuccess/);
    await expect(
      page.getByTestId('decision-definitions-table').getByRole('row').filter({ hasText: 'upload_test_new' })
    ).toHaveCount(1);
  });

  test('reports the second upload of the same file as unchanged', async ({ page }) => {
    const xml = newDmn('upload_test_twice');

    await upload(page, xml);
    await expect(snackbar(page)).toHaveText('DMN definition deployed as version 1');
    await closeSnackbar(page);

    await upload(page, xml);
    await expect(snackbar(page)).toHaveText('DMN definition is unchanged; using existing version 1');
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorInfo/);
  });

  test('reports reformatted identical content as unchanged', async ({ page }) => {
    const xml = newDmn('upload_test_reformatted');
    await upload(page, xml);
    await expect(snackbar(page)).toHaveText('DMN definition deployed as version 1');
    await closeSnackbar(page);

    // Other attribute order and quotes, no whitespace between elements
    const reformatted = xml
      .replace(
        /<decision id="upload_test_decision" name="Upload Test Decision">/,
        "<decision name='Upload Test Decision' id='upload_test_decision'>"
      )
      .replace(/>\s+</g, '><');
    await upload(page, reformatted);
    await expect(snackbar(page)).toHaveText('DMN definition is unchanged; using existing version 1');
  });

  test('reports content without its XML declaration as a new version', async ({ page }) => {
    // The engine counts the declaration as content, unlike the XML parser
    const xml = await storedDmn(page, SPORTS_V2_KEY);
    expect(xml).toMatch(/^<\?xml .*\?>\n/);

    await upload(page, xml.replace(/^<\?xml .*\?>\n/, ''));

    await expect(snackbar(page)).toHaveText('DMN definition deployed as version 3');
  });

  test('compares with the latest version only', async ({ page }) => {
    const first = newDmn('upload_test_versions');

    await upload(page, first);
    await expect(snackbar(page)).toHaveText('DMN definition deployed as version 1');
    await closeSnackbar(page);

    await upload(page, first.replace('"ok"', '"changed"'));
    await expect(snackbar(page)).toHaveText('DMN definition deployed as version 2');
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorSuccess/);
    await closeSnackbar(page);

    // The same content as version 1, which is no longer the latest
    await upload(page, first);
    await expect(snackbar(page)).toHaveText('DMN definition deployed as version 3');
  });

  test('waits for a deployed definition that is not readable yet', async ({ page }) => {
    // A cluster node may read from a replica which applies the deployment later
    const nextKey = await nextMockDecisionDefinitionKey(page);
    await failMockRequests(page, { path: `/v1/dmn-resource-definitions/${nextKey}`, status: 404, times: 2 });

    const readBacks: number[] = [];
    page.on('response', (response) => {
      if (new URL(response.url()).pathname === `/v1/dmn-resource-definitions/${nextKey}`) {
        readBacks.push(response.status());
      }
    });

    await upload(page, newDmn('upload_test_lagging'));

    await expect(snackbar(page)).toHaveText('DMN definition deployed as version 1');
    expect(readBacks).toEqual([404, 404, 200]);
  });

  test('names the key of a new version whose version cannot be read', async ({ page }) => {
    const nextKey = await nextMockDecisionDefinitionKey(page);
    await failMockRequests(page, { path: `/v1/dmn-resource-definitions/${nextKey}`, status: 503 });

    await upload(page, newDmn('upload_test_unreadable'));

    await expect(snackbar(page)).toHaveText(`DMN definition deployed (key ${nextKey})`);
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorSuccess/);
  });

  test('names the key of an unchanged definition whose version cannot be read', async ({ page }) => {
    const xml = await storedDmn(page, SPORTS_V2_KEY);
    await failMockRequests(page, { path: `/v1/dmn-resource-definitions/${SPORTS_V2_KEY}`, status: 503 });

    await upload(page, xml);

    await expect(snackbar(page)).toHaveText(
      `DMN definition is unchanged; using existing definition (key ${SPORTS_V2_KEY})`
    );
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorInfo/);
  });

  test('reports a refused deployment as an error', async ({ page }) => {
    // The mocks refuse a resource without a definitions id, as the engine does
    await upload(page, newDmn('').replace(' id=""', ''));

    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorError/);
    await expect(snackbar(page)).toContainText('400');
    await expect(snackbar(page)).not.toContainText('deployed');
    await expect(snackbar(page)).not.toContainText('unchanged');
  });
});
