import {useEffect, useRef} from 'react';
import { Box, Snackbar, Alert, CircularProgress } from '@mui/material';
import { ConsolePanel } from './ConsolePanel';
import { DesignerToolbar } from './DesignerToolbar';
import type { EditorMode, ConsoleMessage, SnackbarState } from './types';
import { useUnsavedChangesPrompt } from './useUnsavedChangesPrompt';
import { Link } from "react-router-dom";

export interface DesignerShellProps {
  /** Whether definition is loading */
  loading?: boolean;
  /** Current editor mode */
  editorMode: EditorMode;
  /** Whether deployment is in progress */
  deploying: boolean;
  /** Console messages */
  consoleMessages: ConsoleMessage[];
  /** Whether console is open */
  consoleOpen: boolean;
  /** Snackbar state */
  snackbar: SnackbarState;
  /** File input accept types (e.g., ".bpmn,.xml" or ".dmn,.xml") */
  fileAccept: string;
  /** Icon for diagram mode toggle button */
  diagramModeIcon: React.ReactNode;
  /** Custom label for the diagram mode toggle */
  diagramModeLabel?: string;
  /** Custom label for the xml/code mode toggle */
  xmlModeLabel?: string;
  /** Custom icon for the xml/code mode toggle */
  xmlModeIcon?: React.ReactNode;
  /** Whether the deploy button is always disabled (e.g., for form designer) */
  deployDisabled?: boolean;
  /** Whether to hide the console button and panel */
  hideConsole?: boolean;
  /** Test ID prefix for data-testid attributes */
  designerPrefix: string;
  /** Called when editor mode changes */
  onModeChange: (event: React.MouseEvent<HTMLElement>, newMode: EditorMode | null) => void;
  /** Called when a file is uploaded */
  onFileUpload: (event: React.ChangeEvent<HTMLInputElement>) => void;
  /** Called when Download button is clicked */
  onDownload: () => void;
  /** Called when Deploy button is clicked */
  onDeploy: () => void;
  /** Called when Console button is clicked */
  onToggleConsole: () => void;
  /** Called to clear console messages */
  onClearConsole: () => void;
  /** Called when snackbar is closed */
  onCloseSnackbar: () => void;
  /** The diagram editor element (shown when editorMode === 'diagram') */
  diagramEditor: React.ReactNode;
  /** The XML editor element (shown when editorMode === 'xml') */
  xmlEditor: React.ReactNode;
  /** When true, warn before leaving page due to unsaved changes */
  hasUnsavedChanges?: boolean;
  setHasUnsavedChanges: (hasUnsavedChanges: boolean) => void;
  /** The saved XML: content which differs from it is unsaved */
  initialXml: string | undefined;
  xmlContent: string;
}

export const DesignerShell = ({
  loading = false,
  editorMode,
  deploying,
  consoleMessages,
  consoleOpen,
  snackbar,
  fileAccept,
  diagramModeIcon,
  diagramModeLabel,
  xmlModeLabel,
  xmlModeIcon,
  deployDisabled,
  hideConsole,
  designerPrefix,
  onModeChange,
  onFileUpload,
  onDownload,
  onDeploy,
  onToggleConsole,
  onClearConsole,
  onCloseSnackbar,
  diagramEditor,
  xmlEditor,
  hasUnsavedChanges = false,
  setHasUnsavedChanges,
  initialXml,
  xmlContent,
}: DesignerShellProps) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const normalize = (s?: string) => (s ?? '').trim();
  useEffect(() => {
    if (xmlContent && normalize(initialXml) !== normalize(xmlContent)) {
      setHasUnsavedChanges(true);
      localStorage.setItem(`${designerPrefix}-unsaved-changes`, xmlContent)
    }
  }, [initialXml, xmlContent, setHasUnsavedChanges, designerPrefix]);

  // Warn before leaving when there are unsaved changes
  useUnsavedChangesPrompt(hasUnsavedChanges);

  const handleOpenFile = () => {
    fileInputRef.current?.click();
  };

  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 'calc(100vh - 80px)' }}>
        <CircularProgress />
      </Box>
    );
  }

  return (
    <Box sx={{ height: 'calc(100vh - 80px)', display: 'flex', flexDirection: 'column' }} data-testid={`${designerPrefix}-page`}>
      {/* Hidden file input */}
      <Box
        component="input"
        ref={fileInputRef}
        type="file"
        accept={fileAccept}
        onChange={onFileUpload}
        sx={{ display: 'none' }}
        data-testid={`${designerPrefix}-file-input`}
      />

      {/* Editor container */}
      <Box
        sx={{
          flexGrow: 1,
          border: 1,
          borderColor: 'divider',
          borderRadius: '4px 4px 0 0',
          overflow: 'hidden',
          bgcolor: 'background.paper',
          position: 'relative',
        }}
        data-testid={`${designerPrefix}-editor-container`}
      >
        {/* Diagram Editor - always mounted, hidden when in XML mode */}
        <Box
          sx={{
            width: '100%',
            height: '100%',
            display: editorMode === 'diagram' ? 'block' : 'none',
          }}
        >
          {diagramEditor}
        </Box>

        {/* XML Editor - shown when in XML mode */}
        {editorMode === 'xml' && (
          <Box sx={{ width: '100%', height: '100%' }}>{xmlEditor}</Box>
        )}

        {/* Console Panel */}
        {!hideConsole && (
          <ConsolePanel
            messages={consoleMessages}
            open={consoleOpen}
            onClear={onClearConsole}
            onClose={onToggleConsole}
          />
        )}
      </Box>

      {/* Bottom toolbar */}
      <DesignerToolbar
        editorMode={editorMode}
        deploying={deploying}
        consoleOpen={consoleOpen}
        consoleMessageCount={consoleMessages.length}
        diagramModeIcon={diagramModeIcon}
        diagramModeLabel={diagramModeLabel}
        xmlModeLabel={xmlModeLabel}
        xmlModeIcon={xmlModeIcon}
        deployDisabled={deployDisabled}
        hideConsole={hideConsole}
        onModeChange={onModeChange}
        onOpenFile={handleOpenFile}
        onDownload={onDownload}
        onDeploy={onDeploy}
        onToggleConsole={onToggleConsole}
      />

      {/* Snackbar */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={6000}
        onClose={onCloseSnackbar}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert
          onClose={onCloseSnackbar}
          severity={snackbar.severity}
          sx={{ width: '100%' }}
          data-testid={`${designerPrefix}-snackbar`}
        >
          {snackbar.message}
          {snackbar.link && <Box component="span" ml=".3em"><Link to={snackbar.link.url}>{snackbar.link.text}</Link></Box>}
        </Alert>
      </Snackbar>
    </Box>
  );
};
