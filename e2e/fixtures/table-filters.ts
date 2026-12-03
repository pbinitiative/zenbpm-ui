import { expect, type Page } from '@playwright/test';

/** Collects the requests the page makes to the list endpoint at `path`, e.g. `/v1/process-instances`. */
export function trackListRequests(page: Page, path: string): URL[] {
  const requests: URL[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === path) {
      requests.push(url);
    }
  });
  return requests;
}

/** For `expect.poll`: the parameter of the latest request made after the first `since` ones */
export const paramAfter = (requests: URL[], since: number, name: string) => () =>
  requests.length > since ? requests.at(-1)!.searchParams.get(name) : 'no request yet';

/** Waits until the page has run its pending work: a task, then an idle moment of the main thread */
export const waitForIdle = (page: Page) =>
  page.evaluate(() => new Promise((resolve) => setTimeout(() => requestIdleCallback(() => resolve(null)), 0)));

/**
 * Waits until a table has written its filters to the URL and the page is idle again.
 * TableWithFilters reads its own URL writes back when React Router commits them, and a
 * filter changed before that commit is overwritten by the older URL. A step which changes
 * a filter waits here before the next one.
 */
export async function waitForUrlFilters(page: Page, expected: Record<string, string | null>) {
  for (const [name, value] of Object.entries(expected)) {
    await expect.poll(() => new URL(page.url()).searchParams.get(name)).toBe(value);
  }
  await waitForIdle(page);
}

/** Resolves with the response to the next request to `path` whose query has every one of `params` */
export const responseTo = (page: Page, path: string, params: Record<string, string>) =>
  page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === path && Object.entries(params).every(([name, value]) => url.searchParams.get(name) === value);
  });
