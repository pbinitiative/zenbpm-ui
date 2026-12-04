import { test, expect, type Locator, type Page } from '@playwright/test';

// The modeler binds its keyboard shortcuts to the canvas <svg> itself, which
// takes focus when an element is clicked. Canvas shortcuts must therefore work
// on a selected element, and must not fire while focus is elsewhere, such as in
// a properties panel field the user types into. (The properties panel handles
// undo and redo itself; these tests leave that alone.)

test.describe('Process Designer — Keyboard shortcuts', () => {
  test('deletes the selected element and undoes the deletion', async ({ page }) => {
    const startEvent = await openBlankDesigner(page);

    await startEvent.click();
    await expect(canvas(page)).toBeFocused();

    await page.keyboard.press('Delete');
    await expect(startEvent).toHaveCount(0);

    await page.keyboard.press('ControlOrMeta+z');
    await expect(startEvent).toHaveCount(1);
  });

  test('keeps canvas shortcuts out of text typed into the properties panel', async ({ page }) => {
    const startEvent = await openBlankDesigner(page);
    await startEvent.click();

    const name = await nameField(page);
    await name.click();
    await expect(name).toBeFocused();
    // Plain letters such as e, r and c are canvas shortcuts (direct editing,
    // replace, global connect), and Backspace or Delete would remove the
    // element.
    await page.keyboard.type('Order received');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Home');
    await page.keyboard.press('Delete');
    await expect(name).toHaveValue('rder receive');

    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Paid');
    await expect(name).toHaveValue('Paid');

    await expect(startEvent).toHaveCount(1);
    await expect(page.locator('.djs-direct-editing-parent')).toBeHidden();
  });

  test('ignores shortcuts once the canvas has lost focus', async ({ page }) => {
    const startEvent = await openBlankDesigner(page);
    await startEvent.click();
    await expect(canvas(page)).toBeFocused();

    // Clicking the panel header moves focus off the canvas, into the
    // properties panel container.
    await page.locator('.bio-properties-panel-header').click();
    await expect(canvas(page)).not.toBeFocused();

    await page.keyboard.press('Delete');
    await expect(startEvent).toHaveCount(1);
  });
});

async function openBlankDesigner(page: Page): Promise<Locator> {
  await page.goto('/designer/process');
  await expect(page.getByTestId('process-designer-page')).toBeVisible();
  const startEvent = page.locator('.djs-element[data-element-id="StartEvent_1"]');
  await expect(startEvent).toBeVisible({ timeout: 15000 });
  return startEvent;
}

function canvas(page: Page): Locator {
  return page.getByTestId('process-designer-editor-container').locator('.djs-container > svg');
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
