import { test, expect, type Locator, type Page } from '@playwright/test';
import { storedDmn } from '../../fixtures/decision-definitions';
import { holdMockAnswers, releaseMockAnswers, watchRequestsToTheEngine } from '../../fixtures/mock-answers';
import { failMockRequests, navigateInApp } from '../../fixtures/version-history';

// Deploying from the decision designer tells a new version (HTTP 201) from an
// unchanged one the engine reused (HTTP 200). The mock deploy handler in
// `src/mocks/handlers/decisionDefinitions.ts` compares content closely after
// the engine.

/** example_discounts v1, its only version in the mocks */
const DISCOUNTS_KEY = '4000000000000000005';
/** drd_sports v2 */
const SPORTS_KEY = '4000000000000000002';

const deployButton = (page: Page) => page.getByRole('button', { name: 'Deploy', exact: true });
const snackbar = (page: Page) => page.getByTestId('decision-designer-snackbar');

const openDiscounts = async (page: Page) => {
  await page.goto(`/designer/decision/${DISCOUNTS_KEY}`);
  // The first page of a run waits for the dev server to build it
  await expect(page.getByTestId('decision-designer-page')).toBeVisible({ timeout: 15000 });
  const decision = page.locator('.dmn-drd-container .djs-element[data-element-id="discounts"]');
  await expect(decision).toBeVisible({ timeout: 15000 });
  return decision;
};

/** Selects the decision and gives its name field in the properties panel */
const openNameField = async (page: Page, decision: Locator) => {
  await decision.click();
  const general = page.locator('[data-group-id="group-general"]');
  await expect(general).toBeVisible({ timeout: 10000 });
  const entries = general.locator('.bio-properties-panel-group-entries');
  if (!(await entries.evaluate((element) => element.classList.contains('open')))) {
    await general.locator('.bio-properties-panel-group-header').click();
  }
  return general.locator('#bio-properties-panel-name');
};

/** The content kept for restoring unsaved changes, if any */
const unsavedChanges = (page: Page) =>
  page.evaluate(() => localStorage.getItem('decision-designer-unsaved-changes'));

/** Clicks Deploy and keeps the deployment from ending until `releaseMockAnswers` */
const startDeployment = async (page: Page) => {
  await holdMockAnswers(page, { name: 'deployment', path: '/v1/dmn-resource-definitions' });
  await deployButton(page).click();
  await expect(deployButton(page)).toBeDisabled();
};

/** Leaves the designer, whose changes are unsaved, for the decisions page */
const leaveDesigner = async (page: Page) => {
  await page.getByRole('banner').getByText('Decisions', { exact: true }).click();
  await page.getByRole('button', { name: 'Leave' }).click();
  await expect(page.getByTestId('decision-definitions-table')).toBeVisible();
};

const closeSnackbar = async (page: Page) => {
  await snackbar(page).getByRole('button', { name: 'Close' }).click();
  await expect(snackbar(page)).toBeHidden();
};

interface MonacoWindow {
  monaco?: { editor: { getEditors: () => { setValue: (value: string) => void }[] } };
}

const openXmlEditor = async (page: Page) => {
  await page.getByRole('button', { name: 'XML' }).click();
  await page.waitForFunction(() => (window as unknown as MonacoWindow).monaco?.editor.getEditors().length);
};

/**
 * Replaces the XML editor's content and waits until the designer has it. The
 * editor reports changes only a moment after it appears, hence the retry.
 */
const changeXml = (page: Page, xml: string) =>
  expect(async () => {
    await page.evaluate((xml) => {
      (window as unknown as MonacoWindow).monaco?.editor.getEditors()[0].setValue(xml);
    }, xml);
    await expect.poll(() => unsavedChanges(page), { timeout: 500 }).toBe(xml);
  }).toPass({ timeout: 10000 });

/** Opens the decision table of the decision and gives its first input cell */
const openDecisionTable = async (page: Page) => {
  await page.locator('.dmn-drd-container .drill-down-overlay').first().click();
  const cell = page.locator('.dmn-decision-table-container td.input-cell').first();
  await expect(cell).toBeVisible({ timeout: 10000 });
  return cell;
};

const fillCell = async (page: Page, cell: Locator, text: string) => {
  await cell.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(text);
  await expect(cell).toContainText(text);
};

test.describe('Decision Designer — Deploy feedback', () => {
  test('reports an unchanged stored definition as reusing its version', async ({ page }) => {
    await openDiscounts(page);
    expect(await unsavedChanges(page)).toBeNull();

    await deployButton(page).click();

    await expect(snackbar(page)).toContainText('DMN definition is unchanged; using existing version 1');
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorInfo/);
    await expect(snackbar(page).getByRole('link', { name: 'Open v1' })).toHaveAttribute(
      'href',
      `/decision-definitions/${DISCOUNTS_KEY}`
    );
  });

  test('deploys a changed definition, then reports the same content as unchanged', async ({ page }) => {
    const decision = await openDiscounts(page);

    const name = await openNameField(page, decision);
    await name.fill('Applicable Discounts (renamed)');
    await expect(decision).toContainText('Applicable Discounts (renamed)');

    await deployButton(page).click();
    await expect(snackbar(page)).toContainText('DMN definition deployed as version 2');
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorSuccess/);
    await expect(snackbar(page).getByRole('link', { name: 'Open v2' })).toBeVisible();
    await closeSnackbar(page);

    await expect(deployButton(page)).toBeEnabled();
    await deployButton(page).click();
    await expect(snackbar(page)).toContainText('DMN definition is unchanged; using existing version 2');
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorInfo/);
    await expect.poll(() => unsavedChanges(page)).toBeNull();
  });

  test('links to a definition whose version cannot be read without naming one', async ({ page }) => {
    await openDiscounts(page);
    await failMockRequests(page, { path: `/v1/dmn-resource-definitions/${DISCOUNTS_KEY}`, status: 503 });

    await deployButton(page).click();

    await expect(snackbar(page)).toContainText(
      `DMN definition is unchanged; using existing definition (key ${DISCOUNTS_KEY})`
    );
    await expect(snackbar(page).getByRole('link', { name: 'Open', exact: true })).toHaveAttribute(
      'href',
      `/decision-definitions/${DISCOUNTS_KEY}`
    );
  });

  test('keeps a change made in the diagram while deploying', async ({ page }) => {
    const decision = await openDiscounts(page);
    const name = await openNameField(page, decision);
    await name.fill('Deployed name');
    await expect(decision).toContainText('Deployed name');

    await startDeployment(page);
    await name.fill('Name changed meanwhile');
    await expect(decision).toContainText('Name changed meanwhile');
    await releaseMockAnswers(page);

    await expect(snackbar(page)).toContainText('DMN definition deployed as version 2');
    await expect(deployButton(page)).toBeEnabled();
    expect(await unsavedChanges(page)).toContain('Name changed meanwhile');
    await closeSnackbar(page);

    // The change is still in the editor, so that the next deployment has it
    await deployButton(page).click();
    await expect(snackbar(page)).toContainText('DMN definition deployed as version 3');
    await expect(decision).toContainText('Name changed meanwhile');
    await expect.poll(() => unsavedChanges(page)).toBeNull();
  });

  test('keeps a change made in a decision table while deploying', async ({ page }) => {
    await openDiscounts(page);
    const cell = await openDecisionTable(page);
    await fillCell(page, cell, '"deployed"');

    await startDeployment(page);
    await fillCell(page, cell, '"changed meanwhile"');
    await releaseMockAnswers(page);

    await expect(snackbar(page)).toContainText('DMN definition deployed as version 2');
    await expect(cell).toContainText('"changed meanwhile"');
    await expect.poll(() => unsavedChanges(page)).toContain('changed meanwhile');
  });

  test('keeps a change made in the XML editor while unchanged content is deployed', async ({ page }) => {
    await openDiscounts(page);
    await openXmlEditor(page);
    const xml = (await storedDmn(page, DISCOUNTS_KEY)).replace('name="Applicable discounts"', 'name="Deployed name"');
    await changeXml(page, xml);
    await deployButton(page).click();
    await expect(snackbar(page)).toContainText('DMN definition deployed as version 2');
    await expect(deployButton(page)).toBeEnabled();
    expect(await unsavedChanges(page)).toBeNull();
    await closeSnackbar(page);

    const changedXml = xml.replace('name="Deployed name"', 'name="Name changed meanwhile"');
    await startDeployment(page);
    await changeXml(page, changedXml);
    await releaseMockAnswers(page);

    await expect(snackbar(page)).toContainText('DMN definition is unchanged; using existing version 2');
    await expect(deployButton(page)).toBeEnabled();
    expect(await unsavedChanges(page)).toBe(changedXml);
  });

  test('does not switch between the editors while deploying', async ({ page }) => {
    await openDiscounts(page);

    await startDeployment(page);
    await expect(page.getByRole('button', { name: 'XML' })).toBeDisabled();
    await releaseMockAnswers(page);

    await expect(snackbar(page)).toContainText('DMN definition is unchanged; using existing version 1');
    await expect(page.getByRole('button', { name: 'XML' })).toBeEnabled();
  });

  test('leaves another definition opened while deploying alone', async ({ page }) => {
    await openDiscounts(page);

    await startDeployment(page);
    await navigateInApp(page, `/designer/decision/${SPORTS_KEY}`);
    await expect(page.locator('.dmn-drd-container .djs-element[data-element-id="sport"]')).toBeVisible();
    await releaseMockAnswers(page);

    await expect(snackbar(page)).toContainText('DMN definition is unchanged; using existing version 1');
    await expect(deployButton(page)).toBeEnabled();
    expect(await unsavedChanges(page)).toBeNull();
  });

  test('drops the unsaved changes it deployed after the designer was left', async ({ page }) => {
    const decision = await openDiscounts(page);
    const name = await openNameField(page, decision);
    await name.fill('Deployed name');
    await expect.poll(() => unsavedChanges(page)).toContain('Deployed name');
    await fillCell(page, await openDecisionTable(page), '"deployed"');

    await startDeployment(page);
    await leaveDesigner(page);
    expect(await unsavedChanges(page)).not.toBeNull();
    await releaseMockAnswers(page);

    await expect.poll(() => unsavedChanges(page)).toBeNull();
  });

  test('keeps newer unsaved changes after the designer was left', async ({ page }) => {
    const decision = await openDiscounts(page);
    const name = await openNameField(page, decision);
    await name.fill('Deployed name');
    await expect.poll(() => unsavedChanges(page)).toContain('Deployed name');

    await startDeployment(page);
    await leaveDesigner(page);
    await page.evaluate(() => localStorage.setItem('decision-designer-unsaved-changes', 'a newer draft'));
    const answered = watchRequestsToTheEngine(page);
    const readBack = page.waitForResponse(/\/v1\/dmn-resource-definitions\/\d+$/);
    await releaseMockAnswers(page);
    await readBack;
    await answered();

    expect(await unsavedChanges(page)).toBe('a newer draft');
  });

  test('keeps XML which the diagram cannot show in the XML editor', async ({ page }) => {
    const decision = await openDiscounts(page);
    await openXmlEditor(page);
    const xml = (await storedDmn(page, DISCOUNTS_KEY)).replace('name="Applicable discounts"', 'name="Name from XML"');
    const brokenXml = xml.replace('</definitions>', '');
    await changeXml(page, brokenXml);

    await page.getByRole('button', { name: 'Diagram' }).click();

    await expect(snackbar(page)).toContainText('Failed to import XML');
    await expect(page.locator('.monaco-editor').first()).toContainText('Name from XML');
    expect(await unsavedChanges(page)).toBe(brokenXml);

    await changeXml(page, xml);
    await page.getByRole('button', { name: 'Diagram' }).click();
    await expect(decision).toContainText('Name from XML');
  });

  test('shows the XML deployed from the XML editor in the diagram', async ({ page }) => {
    const decision = await openDiscounts(page);
    await openXmlEditor(page);
    await changeXml(page, (await storedDmn(page, DISCOUNTS_KEY)).replace('name="Applicable discounts"', 'name="Name from XML"'));

    await deployButton(page).click();
    await expect(snackbar(page)).toContainText('DMN definition deployed as version 2');
    await expect(deployButton(page)).toBeEnabled();
    expect(await unsavedChanges(page)).toBeNull();

    await page.getByRole('button', { name: 'Diagram' }).click();
    await expect(decision).toContainText('Name from XML');
    // An import into the hidden diagram editor used to leave this error on it
    await expect(page.getByTestId('decision-designer-editor-container')).not.toContainText('non-finite');
  });

  test('shows the XML the designer opened with again after a deployment', async ({ page }) => {
    const decision = await openDiscounts(page);
    const opened = await storedDmn(page, DISCOUNTS_KEY);
    const name = await openNameField(page, decision);
    await name.fill('Deployed name');
    await expect(decision).toContainText('Deployed name');
    await deployButton(page).click();
    await expect(snackbar(page)).toContainText('DMN definition deployed as version 2');

    await openXmlEditor(page);
    await changeXml(page, opened);
    await page.getByRole('button', { name: 'Diagram' }).click();

    await expect(decision).toContainText('Applicable discounts');
  });
});
