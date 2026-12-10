import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ns } from '@base/i18n';
import { useNotification } from '@base/contexts';
import { useConfirmDialog } from '@components/ConfirmDialog';
import {
  archiveProcessDefinition,
  deleteProcessDefinition,
  type ProcessDefinitionSimple,
} from '@base/openapi';
import { apiErrorMessage } from '@base/utils/apiErrorMessage';

/** Whether the rows the table read show a change of a process. */
export type ShowsChange = (rows: ProcessDefinitionSimple[]) => boolean;

/** Every listed version of the process is archived. */
const showsArchived = (processId: string): ShowsChange => (rows) =>
  rows.every((row) => row.bpmnProcessId !== processId || Boolean(row.archivedAt));

/** No version of the process is listed any more. */
const showsDeleted = (processId: string): ShowsChange => (rows) =>
  rows.every((row) => row.bpmnProcessId !== processId);

/**
 * Archive and delete of the process a definition belongs to. Both act on every
 * version of the process, whichever version they are picked on, so the dialog
 * and the notifications name the BPMN process ID rather than the key.
 *
 * The table is read again whatever the answer: a request cut short may have
 * archived or deleted some of the versions already. After a change, onChanged
 * gets what the table has to show, to read it again until it does.
 */
export const useProcessDefinitionActions = (onChanged: (showsChange?: ShowsChange) => void) => {
  const { t } = useTranslation([ns.common, ns.processes]);
  const { showError, showLoading, completeLoading, dismissLoading } = useNotification();
  const { openConfirm } = useConfirmDialog();

  const archiveProcess = useCallback(
    async (definition: ProcessDefinitionSimple) => {
      const processId = definition.bpmnProcessId;
      const confirmed = await openConfirm({
        title: t('processes:dialogs.archiveProcess.title'),
        message: t('processes:dialogs.archiveProcess.message', { processId }),
        confirmText: t('processes:actions.archive'),
        cancelText: t('common:actions.cancel'),
        confirmColor: 'error',
        maxWidth: 'sm',
      });
      if (!confirmed) return;

      // Archiving cancels the running instances of every version, which may take a while.
      const loadingId = showLoading(t('processes:messages.archiving', { processId }));
      try {
        await archiveProcessDefinition(definition.key);
        completeLoading(loadingId, t('processes:messages.processArchived', { processId }));
        onChanged(showsArchived(processId));
      } catch (error) {
        dismissLoading(loadingId);
        const reason = apiErrorMessage(error) ?? t('common:errors.unknownError');
        showError(t('processes:messages.archiveFailed', { processId, reason }));
        onChanged();
      }
    },
    [openConfirm, showLoading, completeLoading, dismissLoading, showError, onChanged, t]
  );

  const deleteProcess = useCallback(
    async (definition: ProcessDefinitionSimple) => {
      const processId = definition.bpmnProcessId;
      const confirmed = await openConfirm({
        title: t('processes:dialogs.deleteProcess.title'),
        message: t('processes:dialogs.deleteProcess.message', { processId }),
        confirmText: t('common:actions.delete'),
        cancelText: t('common:actions.cancel'),
        confirmColor: 'error',
        maxWidth: 'sm',
      });
      if (!confirmed) return;

      const loadingId = showLoading(t('processes:messages.deleting', { processId }));
      try {
        await deleteProcessDefinition(definition.key);
        completeLoading(loadingId, t('processes:messages.processDeleted', { processId }));
        onChanged(showsDeleted(processId));
      } catch (error) {
        dismissLoading(loadingId);
        // A process which still has instances is refused with 409, whose message names them.
        const reason = apiErrorMessage(error) ?? t('common:errors.unknownError');
        showError(t('processes:messages.deleteFailed', { processId, reason }));
        onChanged();
      }
    },
    [openConfirm, showLoading, completeLoading, dismissLoading, showError, onChanged, t]
  );

  return { archiveProcess, deleteProcess } as const;
};
