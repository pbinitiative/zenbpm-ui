import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ns } from '@base/i18n';
import type { DmnDeploymentResult } from '@base/openapi';

/**
 * The feedback for a DMN deployment, worded the same wherever DMN is
 * deployed: a new version is a success, a reused unchanged one is info.
 */
export interface DmnDeploymentMessage {
  message: string;
  severity: 'success' | 'info';
}

export const useDmnDeploymentMessage = () => {
  const { t } = useTranslation([ns.decisions]);

  return useCallback(
    ({ key, outcome, definition }: DmnDeploymentResult): DmnDeploymentMessage => {
      const version = definition?.version;
      if (outcome === 'unchanged') {
        return {
          severity: 'info',
          message:
            version !== undefined
              ? t('decisions:messages.deployUnchanged', { version })
              : t('decisions:messages.deployUnchangedKeyOnly', { key }),
        };
      }
      return {
        severity: 'success',
        message:
          version !== undefined
            ? t('decisions:messages.deployCreated', { version })
            : t('decisions:messages.deployCreatedKeyOnly', { key }),
      };
    },
    [t]
  );
};
