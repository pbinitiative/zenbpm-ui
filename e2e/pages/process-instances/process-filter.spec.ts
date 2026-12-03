import { test, expect, type Locator, type Page } from '@playwright/test';
import { holdMockAnswers, releaseMockAnswers } from '../../fixtures/mock-answers';
import { failMockRequests, navigateInApp } from '../../fixtures/version-history';
import { paramAfter, responseTo, trackListRequests, waitForIdle, waitForUrlFilters } from '../../fixtures/table-filters';

/**
 * PLA-438: the "Select Process Definition" dropdown on Processes → Instances must
 * always show the process filter that is applied to the table, whichever way the
 * filter changed (Clear All, a badge, the URL), and picking a process must apply it.
 */

const PROCESS_ID = 'showcase-process';
const PROCESS_NAME = 'Showcase Process';
const OTHER_PROCESS_ID = 'inclusive-gateway-multiple-tasks';
const INSTANCES_PATH = '/v1/process-instances';
const DEFINITIONS_PATH = '/v1/process-definitions';

const processInput = (table: Locator) => table.getByLabel('Select Process Definition', { exact: true });

/** Opens the dropdown without typing, so the options are the ones it already holds. */
async function pickProcessFromOpenList(page: Page, table: Locator) {
  await processInput(table).click();
  await page.getByRole('option').filter({ hasText: PROCESS_NAME }).first().click();
}

async function pickProcessBySearch(page: Page, table: Locator) {
  const input = processInput(table);
  await input.click();
  const searched = responseTo(page, DEFINITIONS_PATH, { search: 'Showcase' });
  await input.fill('Showcase');
  await searched;
  await page.getByRole('option').filter({ hasText: PROCESS_NAME }).first().click();
}

async function pickState(page: Page, table: Locator, state: string) {
  await table.locator('.MuiFormControl-root').filter({ hasText: 'State' }).first().click();
  await page.getByRole('option', { name: state }).click();
}

const removeBadge = (table: Locator, filterId: string) =>
  table.getByTestId(`filter-badge-${filterId}`).getByTestId('CancelIcon').click();

const optionSearchSpinner = (table: Locator) => table.getByTestId('searchable-select-loading');

/** Types a search into the empty dropdown and waits until the search is sent */
async function typeSearch(page: Page, input: Locator, text: string) {
  const sent = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === DEFINITIONS_PATH && url.searchParams.get('search') === text;
  });
  await input.fill(text);
  await sent;
}

/** Removes the process filter, which empties the dropdown, and waits until it asks for every process again */
async function removeProcessFilterReloadingTheList(page: Page, table: Locator) {
  const fullListRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === DEFINITIONS_PATH && url.searchParams.get('size') === '50' && !url.searchParams.has('search');
  });
  await removeBadge(table, 'bpmnProcessId');
  return fullListRequest;
}

async function expectOnlyProcessRows(table: Locator) {
  const rows = table.getByTestId('data-row');
  await expect(rows.first()).toBeVisible();
  await expect(rows.filter({ hasNotText: PROCESS_NAME })).toHaveCount(0);
}

test.describe('Process Instances - process definition filter (PLA-438)', () => {
  test('Clear All empties the dropdown, and picking the same process applies it again', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    await page.goto('/processes/instances');
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);
    await expect(input).toHaveValue('');

    let since = requests.length;
    await pickProcessBySearch(page, table);
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID });
    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBe(PROCESS_ID);
    since = requests.length;
    await pickState(page, table, 'Active');
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID, state: 'active' });
    await expect.poll(paramAfter(requests, since, 'state')).toBe('active');
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toContainText(PROCESS_NAME);
    await expect(table.getByTestId('filter-badge-state')).toBeVisible();

    since = requests.length;
    await table.getByRole('button', { name: /Clear all/i }).click();
    await waitForUrlFilters(page, { bpmnProcessId: null, state: null });

    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBeNull();
    await expect.poll(paramAfter(requests, since, 'state')).toBeNull();
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toBeHidden();
    await expect(table.getByTestId('filter-badge-state')).toBeHidden();
    await expect(input).toHaveValue('');

    since = requests.length;
    await pickProcessFromOpenList(page, table);
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID });

    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBe(PROCESS_ID);
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toContainText(PROCESS_NAME);
    await expect(input).toHaveValue(PROCESS_NAME);
    await expectOnlyProcessRows(table);
  });

  test('removing the process badge empties the dropdown, which then lists every process again', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    await page.goto('/processes/instances');
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);

    await pickProcessBySearch(page, table);
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID });
    await expect(input).toHaveValue(PROCESS_NAME);

    const since = requests.length;
    await removeBadge(table, 'bpmnProcessId');
    await waitForUrlFilters(page, { bpmnProcessId: null });

    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBeNull();
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toBeHidden();
    await expect(input).toHaveValue('');

    // The options of the "Showcase" search give way to the full list
    await input.click();
    await expect(page.getByRole('option').filter({ hasText: 'Call Activity Simple' })).toBeVisible();
  });

  test('removing the state badge keeps the process filter', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    await page.goto('/processes/instances');
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);

    await pickProcessFromOpenList(page, table);
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID });
    await pickState(page, table, 'Active');
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID, state: 'active' });

    const since = requests.length;
    await removeBadge(table, 'state');
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID, state: null });

    await expect.poll(paramAfter(requests, since, 'state')).toBeNull();
    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBe(PROCESS_ID);
    await expect(table.getByTestId('filter-badge-state')).toBeHidden();
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toContainText(PROCESS_NAME);
    await expect(input).toHaveValue(PROCESS_NAME);
    await expectOnlyProcessRows(table);
  });

  test('a process filter from the URL shows in the dropdown and the badge', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    await page.goto(`/processes/instances?bpmnProcessId=${PROCESS_ID}`);
    const table = page.getByTestId('process-instances-table');

    await expect.poll(paramAfter(requests, 0, 'bpmnProcessId')).toBe(PROCESS_ID);
    await expect(processInput(table)).toHaveValue(PROCESS_NAME);
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toContainText(PROCESS_NAME);
    await expectOnlyProcessRows(table);
  });

  test('the dropdown follows the filter through the Instances tab, back and forward', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    await page.goto(`/processes/instances?bpmnProcessId=${PROCESS_ID}`);
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);
    await expect.poll(paramAfter(requests, 0, 'bpmnProcessId')).toBe(PROCESS_ID);
    await expect(input).toHaveValue(PROCESS_NAME);
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID });

    let since = requests.length;
    await page.getByRole('button', { name: 'Instances', exact: true }).click();
    await expect(page).toHaveURL(/\/processes\/instances$/);
    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBeNull();
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toBeHidden();
    await expect(input).toHaveValue('');
    await waitForUrlFilters(page, { bpmnProcessId: null });

    since = requests.length;
    await page.goBack();
    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBe(PROCESS_ID);
    await expect(input).toHaveValue(PROCESS_NAME);
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toContainText(PROCESS_NAME);
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID });

    since = requests.length;
    await page.goForward();
    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBeNull();
    await expect(input).toHaveValue('');
  });

  test('an id from the URL that no definition has stays visible and can be cleared', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // `__proto__` also checks that the id is never looked up among an object's inherited properties
    for (const unknownId of ['no-such-process', '__proto__']) {
      await page.goto(`/processes/instances?bpmnProcessId=${unknownId}`);
      const table = page.getByTestId('process-instances-table');

      await expect.poll(() => requests.at(-1)?.searchParams.get('bpmnProcessId')).toBe(unknownId);
      await expect(table.getByTestId('filter-badge-bpmnProcessId')).toContainText(unknownId);
      await expect(processInput(table)).toHaveValue(unknownId);
    }
    expect(errors).toEqual([]);

    const table = page.getByTestId('process-instances-table');
    await waitForUrlFilters(page, { bpmnProcessId: '__proto__' });
    const since = requests.length;
    await processInput(table).hover();
    await table.getByRole('button', { name: 'Clear', exact: true }).click();
    await waitForUrlFilters(page, { bpmnProcessId: null });

    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBeNull();
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toBeHidden();
    await expect(processInput(table)).toHaveValue('');
  });

  test('a failed lookup still shows the applied process', async ({ page }) => {
    await page.goto('/processes/instances');
    const table = page.getByTestId('process-instances-table');
    await expect(table.getByTestId('data-row').first()).toBeVisible();
    await failMockRequests(page, { path: DEFINITIONS_PATH, params: { bpmnProcessId: PROCESS_ID }, status: 503 });

    const lookup = responseTo(page, DEFINITIONS_PATH, { bpmnProcessId: PROCESS_ID });
    await navigateInApp(page, `/processes/instances?bpmnProcessId=${PROCESS_ID}`);
    expect((await lookup).status()).toBe(503);

    // The name comes from the definitions the table loaded for its process column
    await expect(processInput(table)).toHaveValue(PROCESS_NAME);
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toContainText(PROCESS_NAME);

    // Options are told apart by process id, so the open list marks the applied process
    await processInput(table).click();
    await expect(page.getByRole('option', { selected: true })).toContainText(PROCESS_NAME);
  });

  test('a lookup that answers after the filter moved on does not bring its process back', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    await page.goto('/processes/instances');
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);
    await expect(table.getByTestId('data-row').first()).toBeVisible();
    await holdMockAnswers(page, { name: 'first', path: DEFINITIONS_PATH, params: { bpmnProcessId: OTHER_PROCESS_ID } });

    // After an in-app navigation the URL is right at once, so wait for the table's own request,
    // which it makes after writing the filter back to the URL
    let since = requests.length;
    await navigateInApp(page, `/processes/instances?bpmnProcessId=${OTHER_PROCESS_ID}`);
    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBe(OTHER_PROCESS_ID);
    since = requests.length;
    await navigateInApp(page, `/processes/instances?bpmnProcessId=${PROCESS_ID}`);
    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBe(PROCESS_ID);
    await expect(input).toHaveValue(PROCESS_NAME);

    const late = responseTo(page, DEFINITIONS_PATH, { bpmnProcessId: OTHER_PROCESS_ID });
    await releaseMockAnswers(page, 'first');
    await late;
    await waitForIdle(page);

    await expect(input).toHaveValue(PROCESS_NAME);
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toContainText(PROCESS_NAME);
  });

  test('a lookup that answers while the user types keeps the typed search', async ({ page }) => {
    // Without the table's name map the dropdown shows the bare id until the lookup answers,
    // so the badge tells when the looked-up name has arrived
    await page.goto('/processes/instances');
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);
    const badge = table.getByTestId('filter-badge-bpmnProcessId');
    await expect(table.getByTestId('data-row').first()).toBeVisible();
    await failMockRequests(page, { path: DEFINITIONS_PATH, params: { onlyLatest: 'true', size: '100' }, status: 503 });
    const nameMapFailed = responseTo(page, DEFINITIONS_PATH, { onlyLatest: 'true', size: '100' });
    await page.getByTestId('refresh-button').click();
    expect((await nameMapFailed).status()).toBe(503);
    await holdMockAnswers(page, { name: 'lookup', path: DEFINITIONS_PATH, params: { bpmnProcessId: PROCESS_ID } });

    await navigateInApp(page, `/processes/instances?bpmnProcessId=${PROCESS_ID}`);
    // While the lookup is held back, the dropdown already shows the applied process
    await expect(input).toHaveValue(PROCESS_ID);
    await expect(badge).toContainText(PROCESS_ID);

    await input.click();
    const searched = responseTo(page, DEFINITIONS_PATH, { search: 'Simple' });
    await input.fill('Simple');
    await searched;
    await releaseMockAnswers(page, 'lookup');
    await expect(badge).toContainText(PROCESS_NAME);
    // The dropdown takes the looked-up option in the same render; let its effects run
    await waitForIdle(page);

    await expect(input).toHaveValue('Simple');
    await expect(page.getByRole('option').filter({ hasText: 'Call Activity Simple' })).toBeVisible();

    await page.keyboard.press('Escape');
    await input.blur();
    await expect(input).toHaveValue(PROCESS_NAME);
  });

  test('a search without matches says so while a process is selected', async ({ page }) => {
    await page.goto(`/processes/instances?bpmnProcessId=${PROCESS_ID}`);
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);
    await expect(input).toHaveValue(PROCESS_NAME);

    await input.click();
    const searched = responseTo(page, DEFINITIONS_PATH, { search: 'no-such-process' });
    await input.fill('no-such-process');
    await searched;

    await expect(page.getByText('No options')).toBeVisible();
    await expect(page.getByRole('option')).toHaveCount(0);
  });

  test('a search that answers after the filter was cleared does not bring its results back', async ({ page }) => {
    await page.goto(`/processes/instances?bpmnProcessId=${PROCESS_ID}`);
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);
    await expect(input).toHaveValue(PROCESS_NAME);
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID });
    await holdMockAnswers(page, { name: 'search', path: DEFINITIONS_PATH, params: { search: 'Showcase' } });

    await input.click();
    const searchSent = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname === DEFINITIONS_PATH && url.searchParams.get('search') === 'Showcase';
    });
    await input.fill('Showcase');
    await searchSent;

    // Removing the filter empties the dropdown, which asks for every process again while the
    // search still waits for its answer. Waiting for the request counts only one made from here on.
    const fullListRequest = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname === DEFINITIONS_PATH && url.searchParams.get('size') === '50' && !url.searchParams.has('search');
    });
    await removeBadge(table, 'bpmnProcessId');
    expect((await (await fullListRequest).response())?.status()).toBe(200);
    await expect(input).toHaveValue('');

    // The full list is shown before the old search answers
    await input.click();
    const fullListOnly = page.getByRole('option').filter({ hasText: 'Call Activity Simple' });
    await expect(fullListOnly).toBeVisible();

    const lateSearch = responseTo(page, DEFINITIONS_PATH, { search: 'Showcase' });
    await releaseMockAnswers(page, 'search');
    // Its whole answer has arrived, and the page has had a task and an idle moment to apply it
    await (await lateSearch).finished();
    await waitForIdle(page);

    // Still the full list, not only the result of the search "Showcase"
    await expect(fullListOnly).toBeVisible();
  });

  test('a search that answers after the filter was cleared does not stop the spinner of the newer one', async ({ page }) => {
    await page.goto(`/processes/instances?bpmnProcessId=${PROCESS_ID}`);
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);
    await expect(input).toHaveValue(PROCESS_NAME);
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID });
    // The search is held first: of two holds which match a request, the first one holds it
    await holdMockAnswers(page, { name: 'search', path: DEFINITIONS_PATH, params: { search: 'Showcase' } });
    await holdMockAnswers(page, { name: 'full list', path: DEFINITIONS_PATH, params: { onlyLatest: 'true', size: '50' } });

    await input.click();
    await typeSearch(page, input, 'Showcase');
    await removeProcessFilterReloadingTheList(page, table);
    await expect(input).toHaveValue('');
    await expect(optionSearchSpinner(table)).toBeVisible();

    const lateSearch = responseTo(page, DEFINITIONS_PATH, { search: 'Showcase' });
    await releaseMockAnswers(page, 'search');
    await (await lateSearch).finished();
    await waitForIdle(page);
    // The full list has not answered yet
    await expect(optionSearchSpinner(table)).toBeVisible();

    await releaseMockAnswers(page, 'full list');
    await expect(optionSearchSpinner(table)).toBeHidden();
    await input.click();
    await expect(page.getByRole('option').filter({ hasText: 'Call Activity Simple' })).toBeVisible();
  });

  test('a search that fails after the filter was cleared shows no error', async ({ page }) => {
    await page.goto(`/processes/instances?bpmnProcessId=${PROCESS_ID}`);
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);
    await expect(input).toHaveValue(PROCESS_NAME);
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID });
    // The mocks hold the search first and answer it with the failure once released
    await holdMockAnswers(page, { name: 'search', path: DEFINITIONS_PATH, params: { search: 'Showcase' } });
    await failMockRequests(page, { path: DEFINITIONS_PATH, params: { search: 'Showcase' }, status: 503 });

    await input.click();
    await typeSearch(page, input, 'Showcase');
    const fullListRequest = await removeProcessFilterReloadingTheList(page, table);
    expect((await fullListRequest.response())?.status()).toBe(200);
    await input.click();
    const fullListOnly = page.getByRole('option').filter({ hasText: 'Call Activity Simple' });
    await expect(fullListOnly).toBeVisible();

    const lateSearch = responseTo(page, DEFINITIONS_PATH, { search: 'Showcase' });
    await releaseMockAnswers(page, 'search');
    const late = await lateSearch;
    expect(late.status()).toBe(503);
    await late.finished();
    await waitForIdle(page);

    await expect(fullListOnly).toBeVisible();
    await expect(page.getByText('Failed to fetch options')).toBeHidden();
  });

  test('typed searches which answer out of order show the newest one', async ({ page }) => {
    await page.goto('/processes/instances');
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);
    await expect(table.getByTestId('data-row').first()).toBeVisible();
    await holdMockAnswers(page, { name: 'first', path: DEFINITIONS_PATH, params: { search: 'Showcase' } });

    await input.click();
    await typeSearch(page, input, 'Showcase');
    const secondSearch = responseTo(page, DEFINITIONS_PATH, { search: 'Call' });
    await input.fill('Call');
    await (await secondSearch).finished();
    const callResult = page.getByRole('option').filter({ hasText: 'Call Activity Simple' });
    await expect(callResult).toBeVisible();

    const lateSearch = responseTo(page, DEFINITIONS_PATH, { search: 'Showcase' });
    await releaseMockAnswers(page, 'first');
    await (await lateSearch).finished();
    await waitForIdle(page);

    await expect(input).toHaveValue('Call');
    await expect(callResult).toBeVisible();
    await expect(page.getByRole('option').filter({ hasText: PROCESS_NAME })).toHaveCount(0);
  });

  test('picking an option typed by its whole name ends the search', async ({ page }) => {
    const requests = trackListRequests(page, INSTANCES_PATH);
    await page.goto('/processes/instances');
    const table = page.getByTestId('process-instances-table');
    const input = processInput(table);
    await expect(table.getByTestId('data-row').first()).toBeVisible();

    // The typed text is the option's label, so picking it does not change the text
    await input.click();
    const searched = responseTo(page, DEFINITIONS_PATH, { search: PROCESS_NAME });
    await input.fill(PROCESS_NAME);
    await searched;
    await page.getByRole('option').filter({ hasText: PROCESS_NAME }).first().click();
    await waitForUrlFilters(page, { bpmnProcessId: PROCESS_ID });
    await expect(input).toBeFocused();

    // The filter is cleared elsewhere while the field still has the focus
    const since = requests.length;
    await navigateInApp(page, '/processes/instances');
    await expect.poll(paramAfter(requests, since, 'bpmnProcessId')).toBeNull();
    await expect(table.getByTestId('filter-badge-bpmnProcessId')).toBeHidden();
    await expect(input).toHaveValue('');
  });
});
