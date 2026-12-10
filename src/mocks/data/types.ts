// Shared types for mock data
// Keys are stored as strings but will be serialized as JSON numbers to simulate real int64 behavior

export interface MockDecisionDefinition {
  key: string;
  version: number;
  decisionDefinitionId: string;
  name?: string;
  resourceName?: string;
  dmnData?: string;
}

export interface MockProcessDefinition {
  key: string;
  version: number;
  bpmnProcessId: string;
  bpmnProcessName?: string;
  bpmnResourceName?: string;
  /** Optional process version tag from `zenbpm:versionTag` */
  versionTag?: string;
  bpmnData: string;
  createdAt: string;
  /** When the process was archived; every version of it carries it. */
  archivedAt?: string;
}

export interface MockElementInstance {
  key: string;
  elementId: string;
  elementType: string;
  state: 'active' | 'completed' | 'terminated' | 'failed';
  startedAt: string;
  completedAt?: string;
  /** Input variables provided to the element at creation time (from BPMN input mappings) */
  inputVariables?: Record<string, unknown>;
  /** Output variables produced by the element on completion (after BPMN output mapping) */
  outputVariables?: Record<string, unknown>;
}

export interface MockProcessInstance {
  key: string;
  processDefinitionKey: string;
  bpmnProcessId: string;
  createdAt: string;
  state: 'active' | 'completed' | 'terminated' | 'failed';
  /** Process type for multi-instance / call-activity / subprocess differentiation */
  processType: 'default' | 'multiInstance' | 'subprocess' | 'callActivity';
  variables: Record<string, unknown>;
  activeElementInstances: Array<{
    key: string;
    elementId: string;
    elementType: string;
  }>;
  /** History of all element instances that have been executed (optional for backward compatibility) */
  history?: MockElementInstance[];
  partition: number;
  /** Key of the parent process instance (only set for child processes) */
  parentProcessInstanceKey?: string;
  /** Version of the definition, for an instance whose definition the mocks leave out */
  version?: number;
}

export interface MockIncident {
  key: string;
  elementInstanceKey: string;
  elementId: string;
  processInstanceKey: string;
  processDefinitionKey: string;
  bpmnProcessId?: string;
  errorType?: string;
  message: string;
  createdAt: string;
  resolvedAt?: string;
  executionToken: string;
  /** The job the incident was created for; absent for incidents without a job. */
  jobKey?: string;
}

// Helper to generate dates in the past
export const daysAgo = (days: number): string => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString();
};

export const hoursAgo = (hours: number): string => {
  const date = new Date();
  date.setHours(date.getHours() - hours);
  return date.toISOString();
};

export const minutesAgo = (minutes: number): string => {
  const date = new Date();
  date.setMinutes(date.getMinutes() - minutes);
  return date.toISOString();
};

// Helper to add time offset to a date string
export const addMinutes = (dateStr: string, minutes: number): string => {
  const date = new Date(dateStr);
  date.setMinutes(date.getMinutes() + minutes);
  return date.toISOString();
};

export const addSeconds = (dateStr: string, seconds: number): string => {
  const date = new Date(dateStr);
  date.setSeconds(date.getSeconds() + seconds);
  return date.toISOString();
};
