import { test, expect, type Locator, type Page } from '@playwright/test';
import { paramAfter, trackListRequests, waitForUrlFilters } from '../../fixtures/table-filters';

/**
 * PLA-438 (Decisions twin): the "Decision Definition" dropdown on Decisions → Instances
 * must always show the decision filter that is applied to the table.
 * The mock decision-instances handler ignores dmnResourceDefinitionId, so these
 * tests check the request parameters, the dropdown and the badge, not the rows.
 */

const DECISION_ID = 'drd_sports';
const DECISION_NAME = 'Sports Decision';
const INSTANCES_PATH = '/v1/decision-instances';

const decisionInput = (table: Locator) => table.getByLabel('Decision Definition', { exact: true });

/** Opens the dropdown without typing, so the options are the ones it already holds. */
async function pickDecisionFromOpenList(page: Page, table: Locator) {
  await decisionInput(table).click();
  await page.getByRole('option').filter({ hasText: DECISION_NAME }).first().click();
}

test.describe('Decision Instances - decision definition filter (PLA-438)', () => {
  test('removing the badge empties the dropdown, and picking the same decision applies it again', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    await page.goto('/decisions/instances');
    const table = page.getByTestId('decision-instances-table');
    const input = decisionInput(table);
    const badge = table.getByTestId('filter-badge-dmnResourceDefinitionId');
    await expect(input).toHaveValue('');

    let since = requests.length;
    await pickDecisionFromOpenList(page, table);
    await waitForUrlFilters(page, { dmnResourceDefinitionId: DECISION_ID });
    await expect.poll(paramAfter(requests, since, 'dmnResourceDefinitionId')).toBe(DECISION_ID);
    await expect(badge).toContainText(DECISION_NAME);

    since = requests.length;
    await badge.getByTestId('CancelIcon').click();
    await waitForUrlFilters(page, { dmnResourceDefinitionId: null });

    await expect.poll(paramAfter(requests, since, 'dmnResourceDefinitionId')).toBeNull();
    await expect(badge).toBeHidden();
    await expect(input).toHaveValue('');

    since = requests.length;
    await pickDecisionFromOpenList(page, table);
    await waitForUrlFilters(page, { dmnResourceDefinitionId: DECISION_ID });

    await expect.poll(paramAfter(requests, since, 'dmnResourceDefinitionId')).toBe(DECISION_ID);
    await expect(badge).toContainText(DECISION_NAME);
    await expect(input).toHaveValue(DECISION_NAME);
  });

  test('a decision filter from the URL shows in the dropdown, and Clear All empties it', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    await page.goto(
      `/decisions/instances?dmnResourceDefinitionId=${DECISION_ID}&evaluatedAtFrom=2020-01-01T00:00:00.000Z`
    );
    const table = page.getByTestId('decision-instances-table');
    const input = decisionInput(table);
    const badge = table.getByTestId('filter-badge-dmnResourceDefinitionId');

    await expect.poll(paramAfter(requests, 0, 'dmnResourceDefinitionId')).toBe(DECISION_ID);
    await expect.poll(paramAfter(requests, 0, 'evaluatedFrom')).toBe('2020-01-01T00:00:00.000Z');
    await expect(input).toHaveValue(DECISION_NAME);
    await expect(badge).toContainText(DECISION_NAME);
    await expect(table.getByTestId('filter-badge-evaluatedAt')).toBeVisible();
    await waitForUrlFilters(page, { dmnResourceDefinitionId: DECISION_ID });

    const since = requests.length;
    await table.getByRole('button', { name: /Clear all/i }).click();
    await waitForUrlFilters(page, { dmnResourceDefinitionId: null, evaluatedAtFrom: null });

    await expect.poll(paramAfter(requests, since, 'dmnResourceDefinitionId')).toBeNull();
    await expect.poll(paramAfter(requests, since, 'evaluatedFrom')).toBeNull();
    await expect(badge).toBeHidden();
    await expect(table.getByTestId('filter-badge-evaluatedAt')).toBeHidden();
    await expect(input).toHaveValue('');
  });

  test('an id from the URL that no definition has stays visible', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    await page.goto('/decisions/instances?dmnResourceDefinitionId=no-such-decision');
    const table = page.getByTestId('decision-instances-table');

    await expect.poll(paramAfter(requests, 0, 'dmnResourceDefinitionId')).toBe('no-such-decision');
    await expect(decisionInput(table)).toHaveValue('no-such-decision');
    await expect(table.getByTestId('filter-badge-dmnResourceDefinitionId')).toContainText('no-such-decision');
  });
});
