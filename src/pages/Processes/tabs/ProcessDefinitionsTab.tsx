import { useState, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ns } from '@base/i18n';
import {
  Box,
  Chip,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Tooltip,
} from '@mui/material';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import ArchiveIcon from '@mui/icons-material/Archive';
import DeleteIcon from '@mui/icons-material/Delete';
import { useNotification } from '@base/contexts';
import { VersionPill } from '@components/VersionPill';
import { NumericBadge } from '@components/NumericBadge';
import { MonoText } from '@components/MonoText';
import {
  TableWithFilters,
  type FilterConfig,
  type FilterValues,
  type SimpleFetchParams,
  type SimpleFetchResult,
} from '@components/TableWithFilters';
import type { Column } from '@components/DataTable';
import { formatDate } from '@components/DiagramDetailLayout/utils';
import {
  getProcessDefinitions,
  getProcessDefinitionStatistics,
  type ProcessDefinitionSimple,
  type InstanceCounts,
  type GetProcessDefinitionsParams, type GetProcessDefinitionStatisticsParams,
} from '@base/openapi';
import { useProcessDefinitionActions } from '../hooks/useProcessDefinitionActions';
import { useRefreshUntilShown } from '../hooks/useRefreshUntilShown';

// Combined type for display: definition data + statistics
interface ProcessDefinitionWithStats extends ProcessDefinitionSimple {
  instanceCounts: InstanceCounts;
}

interface ProcessDefinitionsTabProps {
  refreshKey?: number;
}

export const ProcessDefinitionsTab = ({ refreshKey = 0 }: ProcessDefinitionsTabProps) => {
  const { t } = useTranslation([ns.common, ns.processes]);
  const navigate = useNavigate();
  const { showError } = useNotification();

  const [internalRefreshKey, setInternalRefreshKey] = useState(0);
  const [menuAnchorEl, setMenuAnchorEl] = useState<null | HTMLElement>(null);
  const [menuDefinition, setMenuDefinition] = useState<ProcessDefinitionWithStats | null>(null);

  const [filterValues, setFilterValues] = useState<FilterValues>({
    onlyLatest: 'true',
    search: '',
  });

  const handleRefresh = useCallback(() => {
    setInternalRefreshKey((k) => k + 1);
  }, []);

  const { refreshUntilShown, onRowsRead } = useRefreshUntilShown<ProcessDefinitionWithStats>(handleRefresh);
  const { archiveProcess, deleteProcess } = useProcessDefinitionActions(refreshUntilShown);

  // Fetch process definitions and statistics in a single call, then merge
  const fetchData = useCallback(
    async (params: SimpleFetchParams): Promise<SimpleFetchResult<ProcessDefinitionWithStats>> => {
      // Build params for process definitions endpoint
      const apiParams: GetProcessDefinitionsParams = {
        page: params.page,
        size: params.size,
      };

      // Add onlyLatest filter (read from params.filters to reflect current table state)
      if (params.filters?.onlyLatest === 'true') {
        apiParams.onlyLatest = true;
      }

      // Compute search term from provided params.filters (preferred)
      const searchTerm = params.filters?.search as string | undefined;

      // Add search filter for the process definitions endpoint
      if (searchTerm) {
        apiParams.search = searchTerm;
      }

      // Add sorting — map column ids to API sort fields
      if (params.sortBy) {
        const sortMapping: Record<string, GetProcessDefinitionsParams['sortBy']> = {
          bpmnProcessId: 'bpmnProcessId',
          bpmnProcessName: 'bpmnProcessName',
          name: 'bpmnProcessName',
          version: 'version',
        };
        const mappedSortBy = sortMapping[params.sortBy];
        if (mappedSortBy) {
          apiParams.sortBy = mappedSortBy;
          apiParams.sortOrder = params.sortOrder;
        }
      }

      try {
        const statsParams: GetProcessDefinitionStatisticsParams = {
          page: apiParams.page,
          size: apiParams.size,
          onlyLatest: apiParams.onlyLatest,
        };
        if (searchTerm) {
          statsParams.search = searchTerm;
        }

        // Fetch definitions and statistics in parallel
        const [definitionsData, statisticsResult] = await Promise.allSettled([
          getProcessDefinitions(apiParams),
          getProcessDefinitionStatistics(statsParams),
        ]);

        if (definitionsData.status === 'rejected') {
          throw definitionsData.reason as Error;
        }

        const definitions = definitionsData.value.items || [];

        // Build statistics map — failure is non-fatal, fall back to zero counts
        const statisticsMap = new Map<string, { instanceCounts: InstanceCounts }>();
        if (statisticsResult.status === 'fulfilled') {
          for (const partition of statisticsResult.value.partitions || []) {
            for (const stat of partition.items || []) {
              statisticsMap.set(stat.key, { instanceCounts: stat.instanceCounts });
            }
          }
        } else {
          console.warn('Failed to fetch process definition statistics:', statisticsResult.reason);
        }

        // Merge definitions with statistics
        const items: ProcessDefinitionWithStats[] = definitions.map((def) => {
          const stats = statisticsMap.get(def.key) ?? {
            instanceCounts: { total: 0, active: 0, completed: 0, terminated: 0, failed: 0, withIncident: 0 },
          };
          return { ...def, instanceCounts: stats.instanceCounts };
        });
        onRowsRead(items);

        return {
          items,
          totalCount: definitionsData.value.totalCount ?? items.length,
        };
      } catch (error) {
        console.error('Failed to fetch process definitions:', error);
        showError(t('common:errors.loadFailed'));
        return { items: [], totalCount: 0 };
      }
    },
    // showError, t and onRowsRead are stable refs — no other deps needed since all values come via params
    [showError, t, onRowsRead]
  );

  const handleMenuOpen = useCallback((event: React.MouseEvent<HTMLElement>, row: ProcessDefinitionWithStats) => {
    // The row itself opens the definition detail
    event.stopPropagation();
    setMenuAnchorEl(event.currentTarget);
    setMenuDefinition(row);
  }, []);

  const handleMenuClose = useCallback(() => {
    setMenuAnchorEl(null);
    setMenuDefinition(null);
  }, []);

  const handleArchive = useCallback(() => {
    if (menuDefinition) void archiveProcess(menuDefinition);
    handleMenuClose();
  }, [menuDefinition, archiveProcess, handleMenuClose]);

  const handleDelete = useCallback(() => {
    if (menuDefinition) void deleteProcess(menuDefinition);
    handleMenuClose();
  }, [menuDefinition, deleteProcess, handleMenuClose]);

  // Column definitions
  const columns: Column<ProcessDefinitionWithStats>[] = useMemo(
    () => [
      {
        id: 'key',
        label: t('processes:fields.key'),
        render: (row) => <MonoText>{row.key}</MonoText>,
      },
      {
        id: 'bpmnProcessName',
        label: t('processes:fields.name'),
        sortable: true,
        render: (row) => (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            {row.bpmnProcessName || row.bpmnProcessId}
            {row.archivedAt && (
              <Tooltip title={t('processes:archived.tooltip', { time: formatDate(row.archivedAt) })}>
                <Chip
                  label={t('processes:archived.chip')}
                  size="small"
                  variant="outlined"
                  data-testid="process-archived-chip"
                  sx={{ fontSize: 'caption.fontSize', height: 20 }}
                />
              </Tooltip>
            )}
          </Box>
        ),
      },
      {
        id: 'bpmnProcessId',
        label: t('processes:fields.bpmnProcessId'),
        sortable: true,
      },
      {
        id: 'version',
        label: t('processes:fields.version'),
        sortable: true,
        width: 80,
        align: 'center' as const,
        render: (row) => <VersionPill version={row.version} />,
      },
      {
        id: 'instanceCounts.active',
        label: t('processes:statistics.active'),
        width: 90,
        align: 'center' as const,
        render: (row) => <NumericBadge value={row.instanceCounts.active} color="primary" />,
      },
      {
        id: 'instanceCounts.failed',
        label: t('processes:statistics.failed'),
        width: 90,
        align: 'center' as const,
        render: (row) => <NumericBadge value={row.instanceCounts.failed} color="error" />,
      },
      {
        id: 'instanceCounts.withIncident',
        label: t('processes:statistics.withIncident'),
        width: 110,
        align: 'center' as const,
        render: (row) => <NumericBadge value={row.instanceCounts.withIncident} color="error" />,
      },
      {
        id: 'actions',
        label: '',
        width: 56,
        align: 'center' as const,
        render: (row) => (
          <IconButton
            size="small"
            aria-label={t('processes:actions.rowActions')}
            data-testid="process-definition-row-actions"
            onClick={(e) => handleMenuOpen(e, row)}
          >
            <MoreVertIcon fontSize="small" />
          </IconButton>
        ),
      },
    ],
    [t, handleMenuOpen]
  );

  // Filter configuration with zones
  const filters: FilterConfig[] = useMemo(
    () => [
      {
        id: 'onlyLatest',
        label: t('processes:filters.onlyLatest'),
        type: 'switch',
        zone: 'exposed_first_line',
        hideFilterBadge: true,
      },
      {
        id: 'search',
        label: t('common:search.label'),
        type: 'text',
        zone: 'exposed_first_line',
        align: 'right',
        placeholder: t('processes:filters.searchPlaceholder'),
        width: 250,
      },
    ],
    [t]
  );

  const handleRowClick = useCallback(
    (row: ProcessDefinitionWithStats) => {
      void navigate(`/process-definitions/${row.key}`);
    },
    [navigate]
  );

  const handleFilterChange = useCallback((newFilters: FilterValues) => {
    setFilterValues(newFilters);
  }, []);

  return (
    <Box>
      <TableWithFilters
        columns={columns}
        rowKey="key"
        tableConfig={{
          mode: 'simple',
          fetchData,
          onRefresh: handleRefresh,
        }}
        filters={filters}
        filterValues={filterValues}
        onFilterChange={handleFilterChange}
        onRowClick={handleRowClick}
        serverSideSorting
        refreshKey={refreshKey + internalRefreshKey}
        syncWithUrl
        syncSortingWithUrl
        data-testid="process-definitions-table"
      />

      <Menu anchorEl={menuAnchorEl} open={Boolean(menuAnchorEl)} onClose={handleMenuClose}>
        <MenuItem onClick={handleArchive} data-testid="process-definition-archive">
          <ListItemIcon><ArchiveIcon fontSize="small" /></ListItemIcon>
          <ListItemText>{t('processes:actions.archive')}</ListItemText>
        </MenuItem>
        <MenuItem onClick={handleDelete} data-testid="process-definition-delete">
          <ListItemIcon><DeleteIcon fontSize="small" /></ListItemIcon>
          <ListItemText>{t('common:actions.delete')}</ListItemText>
        </MenuItem>
      </Menu>
    </Box>
  );
};
