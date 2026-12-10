import { useTranslation } from 'react-i18next';
import { ns } from '@base/i18n';
import { Box, Button, CircularProgress, ToggleButtonGroup, ToggleButton, Badge, Divider } from '@mui/material';
import CloudUploadIcon from '@mui/icons-material/CloudUpload';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import CodeIcon from '@mui/icons-material/Code';
import TerminalIcon from '@mui/icons-material/Terminal';
import type { EditorMode } from './types';

export interface DesignerToolbarProps {
  /** Current editor mode */
  editorMode: EditorMode;
  /** Whether deployment is in progress */
  deploying: boolean;
  /** Whether console is open */
  consoleOpen: boolean;
  /** Number of console messages */
  consoleMessageCount: number;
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
  /** Whether to hide the console button and divider */
  hideConsole?: boolean;
  /** Called when editor mode changes */
  onModeChange: (event: React.MouseEvent<HTMLElement>, newMode: EditorMode | null) => void;
  /** Called when Import button is clicked */
  onOpenFile: () => void;
  /** Called when Download button is clicked */
  onDownload: () => void;
  /** Called when Deploy button is clicked */
  onDeploy: () => void;
  /** Called when Console button is clicked */
  onToggleConsole: () => void;
}

export const DesignerToolbar = ({
  editorMode,
  deploying,
  consoleOpen,
  consoleMessageCount,
  diagramModeIcon,
  diagramModeLabel,
  xmlModeLabel,
  xmlModeIcon,
  deployDisabled,
  hideConsole,
  onModeChange,
  onOpenFile,
  onDownload,
  onDeploy,
  onToggleConsole,
}: DesignerToolbarProps) => {
  const { t } = useTranslation([ns.designer]);

  return (
    <Box
      sx={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        px: 1.5,
        py: 0.75,
        bgcolor: 'grey.100',
        borderRadius: '0 0 4px 4px',
        border: 1,
        borderTop: 0,
        borderColor: 'divider',
      }}
    >
      {/* Left side - Mode toggle */}
      <ToggleButtonGroup value={editorMode} exclusive onChange={onModeChange} disabled={deploying} size="small">
        <ToggleButton value="diagram" sx={{ px: 1.5 }}>
          {diagramModeIcon}
          {diagramModeLabel ?? t('designer:modes.diagram')}
        </ToggleButton>
        <ToggleButton value="xml" sx={{ px: 1.5 }}>
          {xmlModeIcon ?? <CodeIcon fontSize="small" sx={{ mr: 0.5 }} />}
          {xmlModeLabel ?? t('designer:modes.xml')}
        </ToggleButton>
      </ToggleButtonGroup>

      {/* Right side - Console and Actions */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        {!hideConsole && (
          <>
            <Button
              variant="text"
              size="small"
              onClick={onToggleConsole}
              startIcon={
                <Badge
                  badgeContent={consoleMessageCount}
                  color="primary"
                  max={99}
                  sx={{
                    '& .MuiBadge-badge': {
                      right: -4,
                      top: -4,
                      fontSize: '0.65rem',
                      height: 16,
                      minWidth: 16,
                    },
                  }}
                >
                  <TerminalIcon fontSize="small" />
                </Badge>
              }
              sx={{
                minWidth: 'auto',
                px: 1.5,
                py: 0.75,
                borderRadius: 1,
                color: consoleOpen ? 'text.primary' : 'text.secondary',
                bgcolor: consoleOpen ? 'background.paper' : 'transparent',
                boxShadow: consoleOpen ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                '&:hover': {
                  bgcolor: consoleOpen ? 'background.paper' : 'action.hover',
                },
              }}
            >
              {t('designer:modes.console')}
            </Button>

            <Divider orientation="vertical" flexItem />
          </>
        )}

        <Button onClick={onOpenFile} size="small" variant="outlined" startIcon={<FolderOpenIcon />}>
          {t('designer:actions.import')}
        </Button>
        <Button onClick={onDownload} size="small" variant="outlined" startIcon={<FileDownloadIcon />}>
          {t('designer:actions.download')}
        </Button>
        <Button
          onClick={onDeploy}
          color="secondary"
          size="small"
          variant="contained"
          disabled={deploying || deployDisabled}
          startIcon={deploying ? <CircularProgress size={16} color="inherit" /> : <CloudUploadIcon />}
        >
          {t('designer:actions.deploy')}
        </Button>
      </Box>
    </Box>
  );
};
