import { test, expect, type Locator, type Page } from '@playwright/test';

// Each view of the decision designer binds its keyboard shortcuts to its own
// container: the decision diagram (DRD) to the canvas <svg>, which takes focus
// when an element is clicked, and the decision table to the table. Shortcuts
// must work there, and canvas shortcuts must not fire while the user types
// into a properties panel field. (The properties panel handles undo and redo
// itself; these tests leave that alone.)

test.describe('Decision Designer — Keyboard shortcuts', () => {
  test('deletes the selected decision and undoes the deletion', async ({ page }) => {
    const decision = await openBlankDesigner(page);

    await decision.click();
    await expect(canvas(page)).toBeFocused();

    await page.keyboard.press('Delete');
    await expect(decision).toHaveCount(0);

    await page.keyboard.press('ControlOrMeta+z');
    await expect(decision).toHaveCount(1);
  });

  test('keeps canvas shortcuts out of text typed into the properties panel', async ({ page }) => {
    const decision = await openBlankDesigner(page);
    await decision.click();

    const name = await nameField(page);
    await name.click();
    await expect(name).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    // Backspace or Delete on the canvas would remove the decision.
    await page.keyboard.type('Approve order');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Home');
    await page.keyboard.press('Delete');
    await expect(name).toHaveValue('pprove orde');

    await expect(decision).toHaveCount(1);
    await expect(page.locator('.djs-direct-editing-parent')).toBeHidden();
  });

  test('undoes a rule added in the decision table', async ({ page }) => {
    await openBlankDesigner(page);
    await page.locator('.drill-down-overlay').first().click();
    const table = page.locator('.tjs-container');
    await expect(table).toBeVisible({ timeout: 10000 });
    const rules = table.locator('tbody tr');
    await expect(rules).toHaveCount(0);

    // Adding a rule moves focus into the new rule's first input cell.
    await table.locator('.add-rule-add').click();
    await expect(rules).toHaveCount(1);
    await expect(table.locator(':focus')).toHaveCount(1);

    await page.keyboard.press('ControlOrMeta+z');
    await expect(rules).toHaveCount(0);
  });
});

async function openBlankDesigner(page: Page): Promise<Locator> {
  await page.goto('/designer/decision');
  await expect(page.getByTestId('decision-designer-page')).toBeVisible();
  const decision = page.locator('.dmn-drd-container .djs-element[data-element-id^="Decision_"]');
  await expect(decision).toBeVisible({ timeout: 15000 });
  return decision;
}

function canvas(page: Page): Locator {
  return page
    .getByTestId('decision-designer-editor-container')
    .locator('.dmn-drd-container .djs-container > svg');
}

async function nameField(page: Page): Promise<Locator> {
  const group = page.locator('[data-group-id="group-general"]');
  await expect(group).toBeVisible({ timeout: 10000 });
  const entries = group.locator('.bio-properties-panel-group-entries');
  if (!(await entries.evaluate((el) => el.classList.contains('open')))) {
    await group.locator('.bio-properties-panel-group-header').click();
  }
  await expect(entries).toHaveClass(/\bopen\b/);
  return group.locator('#bio-properties-panel-name');
}
