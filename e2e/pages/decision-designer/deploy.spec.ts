import { test, expect, type Page } from '@playwright/test';

// Deploying from the decision designer tells a new version (HTTP 201) from an
// unchanged one the engine reused (HTTP 200). The mock deploy handler in
// `src/mocks/handlers/decisionDefinitions.ts` decides like the engine whether
// content is unchanged.

/** example_discounts v1, its only version in the mocks */
const DISCOUNTS_KEY = '4000000000000000005';

const deployButton = (page: Page) => page.getByRole('button', { name: 'Deploy', exact: true });
const snackbar = (page: Page) => page.getByTestId('decision-designer-snackbar');

const openDiscounts = async (page: Page) => {
  await page.goto(`/designer/decision/${DISCOUNTS_KEY}`);
  await expect(page.getByTestId('decision-designer-page')).toBeVisible();
  const decision = page.locator('.dmn-drd-container .djs-element[data-element-id="discounts"]');
  await expect(decision).toBeVisible({ timeout: 15000 });
  return decision;
};

test.describe('Decision Designer — Deploy feedback', () => {
  test('reports an unchanged stored definition as reusing its version', async ({ page }) => {
    await openDiscounts(page);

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

    // Rename the decision in the properties panel
    await decision.click();
    const general = page.locator('[data-group-id="group-general"]');
    await expect(general).toBeVisible({ timeout: 10000 });
    const entries = general.locator('.bio-properties-panel-group-entries');
    if (!(await entries.evaluate((element) => element.classList.contains('open')))) {
      await general.locator('.bio-properties-panel-group-header').click();
    }
    await general.locator('#bio-properties-panel-name').fill('Applicable Discounts (renamed)');
    await expect(decision).toContainText('Applicable Discounts (renamed)');

    await deployButton(page).click();
    await expect(snackbar(page)).toContainText('DMN definition deployed as version 2');
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorSuccess/);
    await expect(snackbar(page).getByRole('link', { name: 'Open v2' })).toBeVisible();
    await snackbar(page).getByRole('button', { name: 'Close' }).click();
    await expect(snackbar(page)).toBeHidden();

    await expect(deployButton(page)).toBeEnabled();
    await deployButton(page).click();
    await expect(snackbar(page)).toContainText('DMN definition is unchanged; using existing version 2');
    await expect(snackbar(page)).toHaveClass(/MuiAlert-colorInfo/);
  });
});
