import { expect, type Locator, type Page } from '@playwright/test';

import { currentProcessId } from './processDesigner';
import { entry, fillEntry, openGroup } from './propertiesPanel';

/** The caller chooses the reference field; no element-type or event-type dispatch. */
async function editReference(page: Page, referenceEntry: string, nameEntry: string): Promise<void> {
  const reference = entry(page, referenceEntry).getByRole('combobox');
  await reference.selectOption({ label: 'Create new ...' });
  const name = `${await currentProcessId(page)}-${nameEntry}`;
  await fillEntry(page, nameEntry, name);
  const id = await reference.inputValue();
  await reference.selectOption('');
  await expect(entry(page, nameEntry)).toHaveCount(0);
  await reference.selectOption(id);
  await expect(entry(page, nameEntry).getByRole('textbox')).toHaveValue(name);
}

export async function editMessageReference(page: Page): Promise<void> {
  await openGroup(page, 'message');
  await editReference(page, 'messageRef', 'messageName');
}

export async function editSignalReference(page: Page): Promise<void> {
  await openGroup(page, 'signal');
  await editReference(page, 'signalRef', 'signalName');
}

export async function editErrorReference(page: Page): Promise<void> {
  await openGroup(page, 'error');
  await editReference(page, 'errorRef', 'errorName');
  await fillEntry(page, 'errorCode', 'E2E_CODE');
}

export async function editEscalationReference(page: Page): Promise<void> {
  await openGroup(page, 'escalation');
  await editReference(page, 'escalationRef', 'escalationName');
  await fillEntry(page, 'escalationCode', 'E2E_CODE');
}

/**
 * Every timer type. The panel offers them all where a timer event can fire more
 * than once while its scope lives: on a non-interrupting boundary event and on
 * the non-interrupting start event of an event sub-process. It also lists them
 * all where a model carries the one type it does not offer on the element.
 */
export const TIMER_TYPES = ['<none>', 'Date', 'Duration', 'Cycle'];

/**
 * The timer types the panel offers on an event which fires once: an intermediate
 * catch event, an interrupting boundary event and the interrupting start event of
 * an event sub-process. The engine does not repeat a cycle there, so none is
 * offered unless the model carries one.
 */
export const ONE_SHOT_TIMER_TYPES = ['<none>', 'Date', 'Duration'];

/**
 * The timer types the panel offers on the start event of a process: the engine
 * takes no duration there, so none is offered unless the model carries one.
 */
export const PROCESS_START_TIMER_TYPES = ['<none>', 'Date', 'Cycle'];

/** The select of the timer type; the timer group has to be open. */
export function timerType(page: Page): Locator {
  return entry(page, 'timerEventDefinitionType').getByRole('combobox');
}

export async function editTimer(
  page: Page,
  definition: string,
  value: string,
  offeredTypes: readonly string[] = TIMER_TYPES,
): Promise<void> {
  await openGroup(page, 'timer');
  const timer = timerType(page);
  await expect(timer.locator('option')).toHaveText([...offeredTypes]);
  await timer.selectOption(definition);
  await fillEntry(page, 'timerEventDefinitionValue', value);
}

/**
 * Sets the timer value as a FEEL expression: it is entered as a static value and
 * turned into an expression with the FEEL toggle, which stores it behind a `=`.
 */
export async function editTimerExpression(
  page: Page,
  definition: string,
  expression: string,
  offeredTypes: readonly string[] = TIMER_TYPES,
): Promise<void> {
  await editTimer(page, definition, expression, offeredTypes);
  const value = entry(page, 'timerEventDefinitionValue');
  await value.getByTitle('Click to set a dynamic value with FEEL expression', { exact: true }).click();
  // A plain input has the textbox role only implicitly; the FEEL editor declares it.
  await expect(value.locator('[role="textbox"]')).toHaveText(expression);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('process-designer-unsaved-changes')))
    .toContain(`>=${expression}</bpmn:${definition}>`);
}
