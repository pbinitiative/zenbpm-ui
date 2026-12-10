import { useCallback, useMemo, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Box, Collapse } from '@mui/material';
import { DataTable, type Column, type SortOrder } from '@components/DataTable';
import {
  PartitionedTable,
  type FilterValues as PartitionedFilterValues,
} from '@components/PartitionedTable';

import type { FilterConfig, FilterGroupConfig, FilterValues, TableConfig } from './types';
import { useFilterState, useFiltersByZone, useTableState, useSimpleFetchData, flattenFilters } from './hooks';
import { computeInitialFilterValues } from './utils/urlHelpers';
import { FirstLineToolbar } from './components/FirstLineToolbar';
import { FilterZoneRenderer } from './components/FilterZoneRenderer';
import { ActiveFilterBadges } from './components/ActiveFilterBadges';

export interface TableWithFiltersProps<T extends object> {
  columns: Column<T>[];
  rowKey: keyof T;
  tableConfig: TableConfig<T>;

  // Filters
  filters?: FilterConfig[];
  filterGroups?: FilterGroupConfig[];
  filterValues?: FilterValues;
  initialFilterValues?: FilterValues;
  onFilterChange?: (filters: FilterValues) => void;

  // Sorting
  defaultSortBy?: string;
  defaultSortOrder?: SortOrder;
  serverSideSorting?: boolean;
  onSortChange?: (sortBy: string, sortOrder: SortOrder) => void;

  // Row interaction
  onRowClick?: (row: T) => void;
  focusedRowKey?: string;
  getRowFocusKey?: (row: T) => string | undefined;
  autoScrollToFocusedRow?: boolean;
  onFocusedRowVisible?: () => void;

  // Test ID
  'data-testid'?: string;

  // Refresh trigger
  refreshKey?: number;

  // URL sync
  syncWithUrl?: boolean;
  syncSortingWithUrl?: boolean;

  // Default page size for partitioned mode
  defaultPageSize?: number;

  /** If set, table re-fetches data on this interval (ms). Set to 0/undefined to disable. */
  autoRefreshInterval?: number;
}

export const TableWithFilters = <T extends object>({
  columns,
  rowKey,
  tableConfig,
  filters = [],
  filterGroups = [],
  filterValues: externalFilterValues,
  initialFilterValues = {},
  onFilterChange,
  defaultSortBy,
  defaultSortOrder = 'asc',
  serverSideSorting = false,
  onSortChange: externalOnSortChange,
  onRowClick,
  focusedRowKey,
  getRowFocusKey,
  autoScrollToFocusedRow = false,
  onFocusedRowVisible,
  'data-testid': testId,
  refreshKey = 0,
  syncWithUrl = false,
  syncSortingWithUrl = false,
  defaultPageSize,
  autoRefreshInterval = 0,
}: TableWithFiltersProps<T>) => {
  const [searchParams] = useSearchParams();

  // Compute initial filter values (only once on mount)
  const computedInitialFilters = useMemo(
    () => computeInitialFilterValues(syncWithUrl, filters, searchParams, initialFilterValues),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // Filter state management
  const { filterValues, activeFilters, handleFilterChange, handleClearFilters, handleRemoveFilter, setInternalFilterValues } =
    useFilterState({
      filters,
      initialFilterValues: computedInitialFilters,
      externalFilterValues,
      onFilterChange,
    });

  // Track previous searchParams to detect external URL changes
  const prevSearchParamsRef = useRef<string>(searchParams.toString());

  // Listen to URL changes and update filter state (for external URL changes like diagram clicks)
  useEffect(() => {
    if (!syncWithUrl || externalFilterValues) return;

    const currentParamsString = searchParams.toString();
    // Skip if params haven't changed (avoid unnecessary processing)
    if (currentParamsString === prevSearchParamsRef.current) return;
    prevSearchParamsRef.current = currentParamsString;

    const flatFilters = flattenFilters(filters);
    const newFilterValues: FilterValues = {};

    flatFilters.forEach((filter) => {
      if (filter.type === 'dateRange') {
        const from = searchParams.get(`${filter.id}From`);
        const to = searchParams.get(`${filter.id}To`);
        if (from || to) {
          newFilterValues[filter.id] = { from: from || undefined, to: to || undefined };
        }
      } else {
        const value = searchParams.get(filter.id);
        if (value) {
          newFilterValues[filter.id] = value;
        }
      }
    });

    setInternalFilterValues(newFilterValues);
  }, [searchParams, syncWithUrl, externalFilterValues, filters, setInternalFilterValues]);

  // Table UI state (sorting, pagination, hideable filters)
  const {
    page,
    pageSize,
    sortBy,
    sortOrder,
    showHideableFilters,
    setPage,
    setPageSize,
    handleSortChange,
    handleToggleHideableFilters,
  } = useTableState({
    defaultSortBy,
    defaultSortOrder,
    syncSortingWithUrl,
    syncWithUrl,
    filters,
    filterValues,
    onSortChange: externalOnSortChange,
  });

  // Resolve external pagination (simple mode only) — overrides internal state when provided
  const externalPage = tableConfig.mode === 'simple' ? tableConfig.page : undefined;
  const externalPageSize = tableConfig.mode === 'simple' ? tableConfig.pageSize : undefined;
  const externalOnPageChange = tableConfig.mode === 'simple' ? tableConfig.onPageChange : undefined;
  const externalOnPageSizeChange = tableConfig.mode === 'simple' ? tableConfig.onPageSizeChange : undefined;
  const simpleSections = tableConfig.mode === 'simple' ? tableConfig.sections : undefined;

  const effectivePage = externalPage !== undefined ? externalPage : page;
  const effectivePageSize = externalPageSize !== undefined ? externalPageSize : pageSize;
  const effectiveOnPageChange = externalOnPageChange ?? setPage;
  const effectiveOnPageSizeChange = externalOnPageSizeChange ?? setPageSize;

  // Filter organization by zone
  const filtersByZone = useFiltersByZone(filters);

  const hasHideableFilters = useMemo(
    () => filters.some((f) => (f.zone ?? 'hideable') === 'hideable'),
    [filters]
  );

  // Handlers that also reset pagination
  const handleFilterChangeWithPageReset = useCallback(
    (filterId: string, value: string | string[] | { from?: string; to?: string }) => {
      handleFilterChange(filterId, value);
      effectiveOnPageChange(0);
    },
    [handleFilterChange, effectiveOnPageChange]
  );

  const handleClearFiltersWithPageReset = useCallback(() => {
    handleClearFilters();
    effectiveOnPageChange(0);
  }, [handleClearFilters, effectiveOnPageChange]);

  const handleRemoveFilterWithPageReset = useCallback(
    (filterId: string) => {
      handleRemoveFilter(filterId);
      effectiveOnPageChange(0);
    },
    [handleRemoveFilter, effectiveOnPageChange]
  );

  // First line toolbar
  const firstLineToolbar = useMemo(
    () => (
      <FirstLineToolbar
        filtersByZone={filtersByZone}
        filterGroups={filterGroups}
        filterValues={filterValues}
        onFilterChange={handleFilterChangeWithPageReset}
        hasHideableFilters={hasHideableFilters}
        showHideableFilters={showHideableFilters}
        onToggleHideableFilters={handleToggleHideableFilters}
      />
    ),
    [
      filtersByZone,
      filterGroups,
      filterValues,
      handleFilterChangeWithPageReset,
      hasHideableFilters,
      showHideableFilters,
      handleToggleHideableFilters,
    ]
  );

  // Second line filters
  const secondLineContent = useMemo(
    () => (
      <FilterZoneRenderer
        zone="exposed_second_line"
        filtersByZone={filtersByZone}
        filterGroups={filterGroups}
        filterValues={filterValues}
        onFilterChange={handleFilterChangeWithPageReset}
      />
    ),
    [filtersByZone, filterGroups, filterValues, handleFilterChangeWithPageReset]
  );

  // Hideable filters content
  const hideableFiltersContent = useMemo(
    () => (
      <FilterZoneRenderer
        zone="hideable"
        filtersByZone={filtersByZone}
        filterGroups={filterGroups}
        filterValues={filterValues}
        onFilterChange={handleFilterChangeWithPageReset}
      />
    ),
    [filtersByZone, filterGroups, filterValues, handleFilterChangeWithPageReset]
  );

  // Hideable filters panel with collapse
  const hideableFiltersPanel = useMemo(
    () =>
      hideableFiltersContent ? (
        <Collapse in={showHideableFilters}>
          <Box sx={{ p: 2, borderBottom: 1, borderColor: 'divider' }}>{hideableFiltersContent}</Box>
        </Collapse>
      ) : null,
    [hideableFiltersContent, showHideableFilters]
  );

  // Active filter badges
  const activeFilterBadgesPanel = useMemo(
    () => (
      <ActiveFilterBadges
        activeFilters={activeFilters}
        onRemoveFilter={handleRemoveFilterWithPageReset}
        onClearAll={handleClearFiltersWithPageReset}
      />
    ),
    [activeFilters, handleRemoveFilterWithPageReset, handleClearFiltersWithPageReset]
  );

  // Server-side fetching for simple mode (when fetchData is provided)
  const simpleFetch = useSimpleFetchData(
    tableConfig.mode === 'simple' && tableConfig.fetchData
      ? {
          fetchData: tableConfig.fetchData,
          page: effectivePage,
          pageSize: effectivePageSize,
          filterValues,
          sortBy,
          sortOrder,
          refreshKey,
          autoRefreshInterval,
        }
      : null
  );

  // A refetch may find fewer rows than the page shown starts at, for instance
  // once the only row of the last page was deleted: show the last page which
  // has rows, which fetches it.
  const fetchedTotalCount = simpleFetch?.loading === false ? simpleFetch.totalCount : undefined;
  useEffect(() => {
    if (fetchedTotalCount === undefined) return;
    const lastPage = Math.max(0, Math.ceil(fetchedTotalCount / effectivePageSize) - 1);
    if (effectivePage > lastPage) effectiveOnPageChange(lastPage);
  }, [fetchedTotalCount, effectivePage, effectivePageSize, effectiveOnPageChange]);

  // Resolve data/loading/totalCount — prefer server-fetched values when fetchData is provided
  const simpleData =
    tableConfig.mode === 'simple'
      ? (simpleFetch?.data ?? tableConfig.data ?? [])
      : [];
  const simpleLoading =
    tableConfig.mode === 'simple'
      ? (simpleFetch?.loading ?? tableConfig.loading)
      : undefined;
  const simpleTotalCount =
    tableConfig.mode === 'simple'
      ? (simpleFetch?.totalCount ?? tableConfig.totalCount)
      : undefined;

  // Combined toolbar for DataTable (simple mode)
  const simpleToolbar = useMemo(() => {
    const hasFirstLine = hasHideableFilters || filters.some((f) => f.zone === 'exposed_first_line');
    const hasSecondLine = filters.some((f) => f.zone === 'exposed_second_line');

    if (!hasFirstLine && !hasSecondLine) {
      return undefined;
    }

    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, width: '100%' }}>
        {hasFirstLine && firstLineToolbar}
        {hasSecondLine && secondLineContent}
      </Box>
    );
  }, [hasHideableFilters, filters, firstLineToolbar, secondLineContent]);

  // Render
  return (
    <Box data-testid={testId}>
      {tableConfig.mode === 'simple' ? (
        <DataTable
          columns={columns}
          data={simpleData}
          sections={simpleSections}
          loading={simpleLoading}
          totalCount={simpleTotalCount}
          rowKey={rowKey}
          page={effectivePage}
          pageSize={effectivePageSize}
          onPageChange={effectiveOnPageChange}
          onPageSizeChange={effectiveOnPageSizeChange}
          sortBy={sortBy}
          sortOrder={sortOrder}
          onSortChange={handleSortChange}
          onRowClick={onRowClick}
          focusedRowKey={focusedRowKey}
          getRowFocusKey={getRowFocusKey}
          autoScrollToFocusedRow={autoScrollToFocusedRow}
          onFocusedRowVisible={onFocusedRowVisible}
          toolbar={
            simpleToolbar || hideableFiltersPanel || filters.length > 0 ? (
              <Box sx={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
                {simpleToolbar}
                {hideableFiltersPanel}
                {activeFilterBadgesPanel}
              </Box>
            ) : undefined
          }
        />
      ) : (
        <PartitionedTable
          columns={columns}
          rowKey={rowKey}
          fetchData={tableConfig.fetchData}
          filters={filterValues as PartitionedFilterValues}
          onRowClick={onRowClick}
          sortBy={sortBy}
          sortOrder={sortOrder}
          serverSideSorting={serverSideSorting}
          refreshKey={refreshKey}
          onSortChange={handleSortChange}
          defaultPageSize={defaultPageSize}
          autoRefreshInterval={autoRefreshInterval}
          toolbar={firstLineToolbar}
          filtersPanel={
            filters.some((f) => f.zone === 'exposed_second_line') ||
            hideableFiltersPanel ||
            filters.length > 0 ? (
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                {filters.some((f) => f.zone === 'exposed_second_line') && (
                  <Box sx={{ p: 2, borderBottom: 1, borderColor: 'divider' }}>{secondLineContent}</Box>
                )}
                {hideableFiltersPanel}
                {activeFilterBadgesPanel}
              </Box>
            ) : undefined
          }
        />
      )}
    </Box>
  );
};
