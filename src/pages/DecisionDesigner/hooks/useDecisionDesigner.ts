import { useState, useRef, useCallback, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ns } from '@base/i18n';
import { getDmnResourceDefinition, deployDmnResourceDefinition } from '@base/openapi';
import { useDmnDeploymentMessage } from '@base/hooks/useDmnDeploymentMessage';
import type { DmnEditorRef } from '@components/DmnEditor';
import {
  type EditorMode,
  type ConsoleMessage,
  useDesignerConsole
} from '@components/DesignerShell';
import type { SnackbarState } from "@components/DesignerShell/types.ts";
import {useConfirmDialog} from "@components/ConfirmDialog";

interface UseDecisionDesignerOptions {
  decisionDefinitionKey?: string;
  designerPrefix: string;
}

interface UseDecisionDesignerResult {
  editorRef: React.RefObject<DmnEditorRef | null>;
  loadingDefinition: boolean;
  deploying: boolean;
  /** What the diagram editor opens with; a change replaces its content */
  initialXml: string | undefined;
  /** The XML as it was loaded, restored or last deployed: content which differs from it is unsaved */
  savedXml: string | undefined;
  editorMode: EditorMode;
  xmlContent: string;
  snackbar: SnackbarState;
  consoleMessages: ConsoleMessage[];
  consoleOpen: boolean;
  handleModeChange: (event: React.MouseEvent<HTMLElement>, newMode: EditorMode | null) => Promise<void>;
  handleDeploy: () => Promise<void>;
  handleFileUpload: (event: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
  handleDownload: () => Promise<void>;
  closeSnackbar: () => void;
  setXmlContent: (content: string) => void;
  toggleConsole: () => void;
  clearConsole: () => void;
  hasUnsavedChanges: boolean;
  setHasUnsavedChanges: (hasUnsavedChanges: boolean) => void;
}

export function useDecisionDesigner({
  decisionDefinitionKey,
  designerPrefix,
}: UseDecisionDesignerOptions): UseDecisionDesignerResult {
  const { t } = useTranslation([ns.common, ns.designer]);
  const editorRef = useRef<DmnEditorRef>(null);
  const deploymentMessage = useDmnDeploymentMessage();

  const [deploying, setDeploying] = useState(false);
  const [loadingDefinition, setLoadingDefinition] = useState(false);
  const [initialXml, setInitialXml] = useState<string | undefined>(undefined);
  const [savedXml, setSavedXml] = useState<string | undefined>(undefined);
  const [editorMode, setEditorMode] = useState<EditorMode>('diagram');
  const [xmlContent, setXmlContent] = useState<string>('');
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  // The content as it is now, for a deployment which ends after it changed
  const xmlContentRef = useRef(xmlContent);
  useEffect(() => {
    xmlContentRef.current = xmlContent;
  }, [xmlContent]);

  const [snackbar, setSnackbar] = useState<SnackbarState>({
    open: false,
    message: '',
    severity: 'success',
  });

  const {
    consoleMessages,
    consoleOpen,
    addConsoleMessage,
    toggleConsole,
    clearConsole,
  } = useDesignerConsole()

  // Load decision definition if key is provided
  const { openConfirm } = useConfirmDialog();
  useEffect(() => {
    if (!decisionDefinitionKey) {
      const unsavedXml = localStorage.getItem(`${designerPrefix}-unsaved-changes`)
      if (unsavedXml) {
        void openConfirm({
          title: t('designer:messages.unsavedChangesTitle'),
          message: t('designer:messages.restoreUnsavedPrompt'),
        }).then((ok) => {
          if (!ok) return;
          setInitialXml(unsavedXml);
          setSavedXml(unsavedXml);
        })
      }
      return;
    }

    const loadDefinition = async () => {
      setLoadingDefinition(true);
      try {
        const data = await getDmnResourceDefinition(decisionDefinitionKey);

        let xml = data.dmnData || '';
        if (xml && !xml.startsWith('<')) {
          // Base64 decode
          xml = new TextDecoder().decode(Uint8Array.from(atob(xml), (c) => c.charCodeAt(0)));
        }

        setInitialXml(xml);
        setSavedXml(xml);
        setXmlContent(xml);
      } catch {
        setSnackbar({
          open: true,
          message: t('designer:messages.loadDefinitionFailed'),
          severity: 'error',
        });
      } finally {
        setLoadingDefinition(false);
      }
    };

    void loadDefinition();
  }, [decisionDefinitionKey, designerPrefix, openConfirm, t]);

  // Handle mode change
  const handleModeChange = useCallback(
    async (_: React.MouseEvent<HTMLElement>, newMode: EditorMode | null) => {
      if (!newMode) return;

      if (newMode === 'xml' && editorMode === 'diagram') {
        if (editorRef.current) {
          try {
            const xml = await editorRef.current.getXml();
            setXmlContent(xml);
          } catch {
            setSnackbar({
              open: true,
              message: t('designer:messages.xmlExportFailed'),
              severity: 'error',
            });
            return;
          }
        }
      } else if (newMode === 'diagram' && editorMode === 'xml') {
        // Shown first, since the import fits the diagram to its visible size
        flushSync(() => setEditorMode(newMode));
        try {
          if (xmlContent) await editorRef.current?.importXml(xmlContent);
          else await editorRef.current?.createNew();
        } catch {
          // The diagram editor still holds its previous content, so staying in
          // it would lose the XML or deploy something else
          setEditorMode('xml');
          setSnackbar({
            open: true,
            message: t('designer:messages.xmlImportFailed'),
            severity: 'error',
          });
        }
        return;
      }

      setEditorMode(newMode);
    },
    [editorMode, xmlContent, t]
  );

  // Takes over the XML deployed from `editor` as the saved state. The editors
  // stay editable while deploying, so the content may be newer than that: it is
  // left in place, and stays an unsaved change. `editorMode` and `xmlContent`
  // are those the deployment started with; the mode cannot change meanwhile.
  const markDeployed = useCallback(
    async (deployedXml: string, editor: DmnEditorRef | null) => {
      const draftKey = `${designerPrefix}-unsaved-changes`;

      if (editorRef.current !== editor) {
        // The designer was left or shows another definition by now, so that all
        // there is to do is to drop the draft, unless it is a newer one
        const draft = localStorage.getItem(draftKey);
        if (draft === xmlContent || draft === deployedXml) localStorage.removeItem(draftKey);
        return;
      }

      let currentXml: string | undefined = xmlContentRef.current;
      if (editorMode === 'diagram') {
        // Asks the editor: onChange does not report edits in every DMN view
        currentXml = await editor?.getXml().catch(() => undefined);
        if (currentXml) setXmlContent(currentXml);
      }

      setSavedXml(deployedXml);
      if (currentXml?.trim() === deployedXml.trim()) {
        setHasUnsavedChanges(false);
        localStorage.removeItem(draftKey);
      }
    },
    [designerPrefix, editorMode, xmlContent]
  );

  // Handle deploy
  const handleDeploy = useCallback(async () => {
    setDeploying(true);
    addConsoleMessage('info', 'Starting deployment...');
    const editor = editorRef.current;

    try {
      let xml: string;

      if (editorMode === 'xml') {
        xml = xmlContent;
      } else if (editor) {
        xml = await editor.getXml();
      } else {
        throw new Error('Editor not ready');
      }

      if (!xml) {
        throw new Error('No XML content');
      }

      const blob = new Blob([xml], { type: 'application/xml' });
      const result = await deployDmnResourceDefinition(blob);

      // Log the outcome with details and link
      const { message, severity } = deploymentMessage(result);
      const { key, definition } = result;
      const version = definition?.version;
      const dmnId = definition?.dmnResourceDefinitionId;
      const name = definition?.dmnDefinitionName;
      const detailsText = [
        `Key: ${key}`,
        version !== undefined ? `Version: ${version}` : null,
        dmnId ? `DMN Resource ID: ${dmnId}` : null,
        name ? `Name: ${name}` : null,
      ]
        .filter(Boolean)
        .join('\n');

      const link = {
        text: version !== undefined ? `${t('common:actions.open')} v${version}` : t('common:actions.open'),
        url: `/decision-definitions/${key}`,
      };
      addConsoleMessage(severity, message, {
        details: detailsText,
        link: link,
      });

      setSnackbar({
        open: true,
        message,
        link: link,
        severity,
      });

      await markDeployed(xml, editor);
    } catch (err) {
      // Extract detailed error information
      let errorMessage = t('designer:messages.deployFailed');
      let errorDetails: string | undefined;

      if (err instanceof Error) {
        errorMessage = err.message;

        // Try to extract more details from axios error response
        const errorAny = err as unknown as Record<string, unknown>;
        if (errorAny.response && typeof errorAny.response === 'object') {
          const response = errorAny.response as Record<string, unknown>;
          if (response.data && typeof response.data === 'object') {
            const data = response.data as Record<string, unknown>;
            if (data.message && typeof data.message === 'string') {
              errorMessage = data.message;
            }
            if (data.details && typeof data.details === 'string') {
              errorDetails = data.details;
            } else if (data.error && typeof data.error === 'string') {
              errorDetails = data.error;
            }
            // Include the full error response for debugging if no specific details found
            if (!errorDetails) {
              try {
                errorDetails = JSON.stringify(data, null, 2);
              } catch {
                // Ignore JSON stringify errors
              }
            }
          }
        }
      }

      // Log error to console (will auto-open)
      addConsoleMessage('error', `Deployment failed: ${errorMessage}`, { details: errorDetails });

      // Show simple snackbar - details are in console
      setSnackbar({
        open: true,
        message: t('designer:messages.deployFailedCheckConsole'),
        severity: 'error',
      });
    } finally {
      setDeploying(false);
    }
  }, [t, editorMode, xmlContent, addConsoleMessage, deploymentMessage, markDeployed]);

  // Handle file upload
  const handleFileUpload = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      try {
        const xml = await file.text();
        if (editorMode === 'xml') {
          setXmlContent(xml);
        } else if (editorRef.current) {
          await editorRef.current.importXml(xml);
        }
        setSnackbar({
          open: true,
          message: t('designer:messages.fileLoaded'),
          severity: 'success',
        });
      } catch {
        setSnackbar({
          open: true,
          message: t('designer:messages.fileLoadFailed'),
          severity: 'error',
        });
      }

      event.target.value = '';
    },
    [t, editorMode]
  );

  // Handle download
  const handleDownload = useCallback(async () => {
    try {
      let xml: string;

      if (editorMode === 'xml') {
        xml = xmlContent;
      } else if (editorRef.current) {
        xml = await editorRef.current.getXml();
      } else {
        throw new Error('Editor not ready');
      }

      if (!xml) {
        throw new Error('No XML content');
      }

      const blob = new Blob([xml], { type: 'application/xml' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'diagram.dmn';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      setSnackbar({
        open: true,
        message: t('designer:messages.downloadFailed'),
        severity: 'error',
      });
    }
  }, [t, editorMode, xmlContent]);

  // Close snackbar
  const closeSnackbar = useCallback(() => {
    setSnackbar((prev) => ({ ...prev, open: false }));
  }, []);

  return {
    editorRef,
    loadingDefinition,
    deploying,
    initialXml,
    savedXml,
    editorMode,
    xmlContent,
    snackbar,
    consoleMessages,
    consoleOpen,
    handleModeChange,
    handleDeploy,
    handleFileUpload,
    handleDownload,
    closeSnackbar,
    setXmlContent,
    toggleConsole,
    clearConsole,
    hasUnsavedChanges,
    setHasUnsavedChanges,
  };
}
