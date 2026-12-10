import type { Page } from '@playwright/test';

/**
 * The key the mocks give the next new decision definition version: one past
 * the highest one they hold, whatever definitions the mock data lists.
 */
export const nextMockDecisionDefinitionKey = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const definitions = (window as unknown as { __mockDecisionDefinitions: { key: string }[] })
      .__mockDecisionDefinitions;
    const highest = definitions.reduce((max, { key }) => (BigInt(key) > max ? BigInt(key) : max), 0n);
    return (highest + 1n).toString();
  });

/** The stored XML of a mock decision definition, read through the mocks */
export const storedDmn = (page: Page, key: string): Promise<string> =>
  page.evaluate(async (key) => {
    const response = await fetch(`/v1/dmn-resource-definitions/${key}`);
    return ((await response.json()) as { dmnData: string }).dmnData;
  }, key);
