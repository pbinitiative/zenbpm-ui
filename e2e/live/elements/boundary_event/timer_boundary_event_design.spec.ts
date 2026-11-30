import {expect, test, type Page} from '@playwright/test';

import {
    changeElement,
    downloadBpmnXml,
    expectPropertiesRoundTrip,
    selectShape,
} from '../../helpers/processDesigner';
import {expectPropertyGroups, openGroup} from '../../helpers/propertiesPanel';
import {expectMetadataXml} from '../../helpers/commonProperties';
import {ONE_SHOT_TIMER_TYPES, TIMER_TYPES, editTimer, editTimerExpression, timerType} from '../../helpers/eventProperties';
import {expectEventDefinitions, expectTimerValue, expectXmlElements} from '../../helpers/bpmnAssertions';
import {deployProcess, expectDeploymentSaved} from '../../helpers/processDeployment';
import {
    ELEMENT_ID,
    PROPERTY_GROUPS,
    createBoundaryDiagram,
    editBoundaryEventProperties,
    expectBoundaryEventXml,
} from './boundaryEventHelpers';

test.describe('Timer boundary event — timeDate — interrupting', () => {
    test.beforeEach(async ({page}) => {
        await createBoundaryDiagram(page);
        await selectShape(page, ELEMENT_ID);
        await changeElement(page, 'Timer boundary event');
    });

    test('designs the element and exports its BPMN type and variant', async ({page}) => {
        const xml = await downloadBpmnXml(page);
        await expectDesign(page, xml, ELEMENT_ID);
    });

    test('shows, edits and persists properties through XML import', async ({page}) => {
        const editedId = await editBoundaryEventProperties(page);
        await editTimer(page, 'timeDate', '2030-01-01T12:00:00Z', ONE_SHOT_TIMER_TYPES);
        await expectPropertyGroups(page, [...PROPERTY_GROUPS, 'timer']);
        const xml = await expectPropertiesRoundTrip(page, () => selectShape(page, editedId));
        expectMetadataXml(xml);
        await expectDesign(page, xml, editedId);
    });

    test('deploys the designed process and reads back its BPMN XML', async ({page}) => {
        await editTimer(page, 'timeDate', '2030-01-01T12:00:00Z', ONE_SHOT_TIMER_TYPES);
        const xml = await downloadBpmnXml(page);
        await expectDesign(page, xml, ELEMENT_ID);
        const response = await deployProcess(page);
        await expectDeploymentSaved(page, response, xml);
    });

    async function expectDesign(page: Page, xml: string, id: string): Promise<void> {
        await expectBoundaryTimerDesign(page, xml, id);
    }
});

test.describe('Timer boundary event — timeDuration — interrupting', () => {
    test.beforeEach(async ({page}) => {
        await createBoundaryDiagram(page);
        await selectShape(page, ELEMENT_ID);
        await changeElement(page, 'Timer boundary event');
    });

    test('designs the element and exports its BPMN type and variant', async ({page}) => {
        const xml = await downloadBpmnXml(page);
        await expectDesign(page, xml, ELEMENT_ID);
    });

    test('shows, edits and persists properties through XML import', async ({page}) => {
        const editedId = await editBoundaryEventProperties(page);
        await editTimer(page, 'timeDuration', 'PT1H', ONE_SHOT_TIMER_TYPES);
        await expectPropertyGroups(page, [...PROPERTY_GROUPS, 'timer']);
        const xml = await expectPropertiesRoundTrip(page, () => selectShape(page, editedId));
        expectMetadataXml(xml);
        await expectDesign(page, xml, editedId);
    });

    test('deploys the designed process and reads back its BPMN XML', async ({page}) => {
        await editTimer(page, 'timeDuration', 'PT1H', ONE_SHOT_TIMER_TYPES);
        const xml = await downloadBpmnXml(page);
        await expectDesign(page, xml, ELEMENT_ID);
        const response = await deployProcess(page);
        await expectDeploymentSaved(page, response, xml);
    });

    async function expectDesign(page: Page, xml: string, id: string): Promise<void> {
        await expectBoundaryTimerDesign(page, xml, id);
    }
});

// A cycle is repeated for as long as the activity is active, which an
// interrupting boundary event ends with the first occurrence. So the panel
// offers a cycle on a non-interrupting boundary event only.
test.describe('Timer boundary event — timeCycle — non-interrupting', () => {
    test.beforeEach(async ({page}) => {
        await createBoundaryDiagram(page);
        await selectShape(page, ELEMENT_ID);
        await changeElement(page, 'Timer boundary event (non-interrupting)');
    });

    test('designs the element and exports its BPMN type and variant', async ({page}) => {
        const xml = await downloadBpmnXml(page);
        await expectDesign(page, xml, ELEMENT_ID);
    });

    test('shows, edits and persists properties through XML import', async ({page}) => {
        const editedId = await editBoundaryEventProperties(page);
        await editTimer(page, 'timeCycle', 'R3/PT1H');
        await expectPropertyGroups(page, [...PROPERTY_GROUPS, 'timer']);
        const xml = await expectPropertiesRoundTrip(page, () => selectShape(page, editedId));
        expectMetadataXml(xml);
        await expectDesign(page, xml, editedId);
        await expectTimerValue(page, xml, editedId, 'timeCycle', 'R3/PT1H');
    });

    test('deploys the designed process and reads back its BPMN XML', async ({page}) => {
        await editTimer(page, 'timeCycle', 'R3/PT1H');
        const xml = await downloadBpmnXml(page);
        await expectDesign(page, xml, ELEMENT_ID);
        const response = await deployProcess(page);
        await expectDeploymentSaved(page, response, xml);
    });

    test('keeps the cycle on show when the event becomes interrupting, and offers none after', async ({page}) => {
        await editTimer(page, 'timeCycle', 'R3/PT1H');
        await changeElement(page, 'Timer boundary event');
        await selectShape(page, ELEMENT_ID);
        await openGroup(page, 'timer');
        await expect(timerType(page)).toHaveValue('timeCycle');
        await expect(timerType(page).locator('option')).toHaveText(TIMER_TYPES);

        await timerType(page).selectOption('timeDuration');
        await expect(timerType(page).locator('option')).toHaveText(ONE_SHOT_TIMER_TYPES);
    });

    async function expectDesign(page: Page, xml: string, id: string): Promise<void> {
        await expectBoundaryTimerDesign(page, xml, id);
        await expectXmlElements(page, xml, `[id="${id}"]`, [{attributes: {cancelActivity: 'false'}}]);
    }
});

test.describe('Timer boundary event — timeCycle — interrupting', () => {
    test.beforeEach(async ({page}) => {
        await createBoundaryDiagram(page);
        await selectShape(page, ELEMENT_ID);
        await changeElement(page, 'Timer boundary event');
    });

    test('offers no cycle on an interrupting boundary event', async ({page}) => {
        await openGroup(page, 'timer');
        await expect(timerType(page).locator('option')).toHaveText(ONE_SHOT_TIMER_TYPES);
        await timerType(page).selectOption('timeDuration');
        await expect(timerType(page).locator('option')).toHaveText(ONE_SHOT_TIMER_TYPES);
    });
});

test.describe('Timer boundary event — timeDuration — non-interrupting', () => {
    test.beforeEach(async ({page}) => {
        await createBoundaryDiagram(page);
        await selectShape(page, ELEMENT_ID);
        await changeElement(page, 'Timer boundary event (non-interrupting)');
    });

    test('designs the element and exports its BPMN type and variant', async ({page}) => {
        const xml = await downloadBpmnXml(page);
        await expectDesign(page, xml, ELEMENT_ID);
    });

    test('shows, edits and persists properties through XML import', async ({page}) => {
        const editedId = await editBoundaryEventProperties(page);
        await editTimer(page, 'timeDuration', 'PT1H');
        await expectPropertyGroups(page, [...PROPERTY_GROUPS, 'timer']);
        const xml = await expectPropertiesRoundTrip(page, () => selectShape(page, editedId));
        expectMetadataXml(xml);
        await expectDesign(page, xml, editedId);
    });

    test('deploys the designed process and reads back its BPMN XML', async ({page}) => {
        await editTimer(page, 'timeDuration', 'PT1H');
        const xml = await downloadBpmnXml(page);
        await expectDesign(page, xml, ELEMENT_ID);
        const response = await deployProcess(page);
        await expectDeploymentSaved(page, response, xml);
    });

    async function expectDesign(page: Page, xml: string, id: string): Promise<void> {
        await expectBoundaryTimerDesign(page, xml, id);
        await expectXmlElements(page, xml, `[id="${id}"]`, [{attributes: {cancelActivity: 'false'}}]);
    }
});

test.describe('Timer boundary event — timeDuration FEEL expression — interrupting', () => {
    test.beforeEach(async ({page}) => {
        await createBoundaryDiagram(page);
        await selectShape(page, ELEMENT_ID);
        await changeElement(page, 'Timer boundary event');
    });

    test('designs the element and exports its BPMN type and variant', async ({page}) => {
        await editTimerExpression(page, 'timeDuration', 'waitFor', ONE_SHOT_TIMER_TYPES);
        const xml = await downloadBpmnXml(page);
        await expectDesign(page, xml, ELEMENT_ID);
    });

    test('shows, edits and persists properties through XML import', async ({page}) => {
        const editedId = await editBoundaryEventProperties(page);
        await editTimerExpression(page, 'timeDuration', 'waitFor', ONE_SHOT_TIMER_TYPES);
        await expectPropertyGroups(page, [...PROPERTY_GROUPS, 'timer']);
        const xml = await expectPropertiesRoundTrip(page, () => selectShape(page, editedId));
        expectMetadataXml(xml);
        await expectDesign(page, xml, editedId);
    });

    test('deploys the designed process and reads back its BPMN XML', async ({page}) => {
        await editTimerExpression(page, 'timeDuration', 'waitFor', ONE_SHOT_TIMER_TYPES);
        const xml = await downloadBpmnXml(page);
        await expectDesign(page, xml, ELEMENT_ID);
        const response = await deployProcess(page);
        await expectDeploymentSaved(page, response, xml);
    });

    async function expectDesign(page: Page, xml: string, id: string): Promise<void> {
        await expectBoundaryTimerDesign(page, xml, id);
        await expectTimerValue(page, xml, id, 'timeDuration', '=waitFor');
    }
});

async function expectBoundaryTimerDesign(page: Page, xml: string, id: string): Promise<void> {
    await expectBoundaryEventXml(page, xml, id);
    await expectXmlElements(page, xml, `[id="${id}"]`, [{attributes: {attachedToRef: 'Host_task'}}]);
    await expectEventDefinitions(page, xml, id, ['timerEventDefinition']);
}
