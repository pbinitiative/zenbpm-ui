import { useState, useCallback, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ns } from '@base/i18n';
import { Autocomplete, Box, CircularProgress, TextField } from '@mui/material';
import type { AutocompleteInputChangeReason } from '@mui/material';

export interface SearchableSelectProps<T> {
  value: T | null;
  onChange: (value: T | null) => void;
  /** Stable function (wrap in useCallback) that fetches options for a given search string */
  fetchOptions: (search: string) => Promise<T[]>;
  /** Returns the primary display label for an option */
  getOptionLabel: (option: T) => string;
  /** Returns an optional secondary subtitle for an option (e.g. the raw ID when a name is shown) */
  getOptionSubtitle?: (option: T) => string | undefined;
  /** Returns a unique key for an option – used for equality checks and React keys */
  getOptionKey: (option: T) => React.Key;
  label: string;
  disabled?: boolean;
  size?: 'small' | 'medium';
}

const DEBOUNCE_MS = 300;

export const SearchableSelect = <T,>({
  value,
  onChange,
  fetchOptions,
  getOptionLabel,
  getOptionSubtitle,
  getOptionKey,
  label,
  disabled,
  size = 'small',
}: SearchableSelectProps<T>) => {
  const { t } = useTranslation(ns.common);
  const [options, setOptions] = useState<T[]>([]);
  const [loading, setLoading] = useState(false);
  const [inputValue, setInputValue] = useState('');
  const [fetchError, setFetchError] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Whether the input holds a search the user is typing, from the first keystroke until
  // an option is picked, the input is cleared or it loses focus
  const typingRef = useRef(false);
  // The newest search started: the options show its answer, or will once it arrives
  const lastSearchRef = useRef('');
  // Numbers the searches: only the newest one's answer is shown, so an older
  // search which answers late cannot replace the options of a newer one
  const searchCountRef = useRef(0);

  const doFetch = useCallback(
    async (search: string) => {
      const searchNumber = ++searchCountRef.current;
      lastSearchRef.current = search;
      setLoading(true);
      try {
        const items = await fetchOptions(search);
        if (searchNumber !== searchCountRef.current) return;
        setOptions(items);
        setFetchError(null);
      } catch (err: unknown) {
        if (searchNumber !== searchCountRef.current) return;
        console.error('Failed to fetch options:', err);
        setOptions([]);
        setFetchError(t('errors.failedToFetchOptions'));
      } finally {
        if (searchNumber === searchCountRef.current) setLoading(false);
      }
    },
    [fetchOptions, t],
  );

  // Load initial options on mount
  useEffect(() => {
    void doFetch('');
  }, [doFetch]);

  // When the select goes away: no search is started after it, and none still running is shown
  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      searchCountRef.current += 1;
    },
    [],
  );

  const handleInputChange = useCallback(
    (_: unknown, newInputValue: string, reason: AutocompleteInputChangeReason) => {
      // A value changed from outside ('reset') would replace the text with its label:
      // keep the user's search instead; the label comes back when the input loses focus.
      if (reason === 'reset' && typingRef.current) return;
      typingRef.current = reason === 'input';
      setInputValue(newInputValue);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (reason !== 'input') {
        // Emptied by a clear: list every option again rather than the last search's
        if (newInputValue === '' && lastSearchRef.current !== '') void doFetch('');
        return;
      }
      debounceRef.current = setTimeout(() => void doFetch(newInputValue), DEBOUNCE_MS);
    },
    [doFetch],
  );

  return (
    <Autocomplete<T>
      value={value}
      inputValue={inputValue}
      options={options}
      loading={loading}
      disabled={disabled}
      size={size}
      filterOptions={(x) => x}
      getOptionLabel={getOptionLabel}
      isOptionEqualToValue={(option, val) => getOptionKey(option) === getOptionKey(val)}
      onChange={(_, newValue) => {
        // A pick ends the search, also when the typed text already was the option's label,
        // for which MUI reports no input change
        typingRef.current = false;
        onChange(newValue);
      }}
      onInputChange={handleInputChange}
      onBlur={() => {
        typingRef.current = false;
      }}
      noOptionsText={fetchError ?? t('noOptions') }
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          slotProps={{
            input: {
              ...params.InputProps,
              endAdornment: (
                <>
                  {loading ? <CircularProgress size={20} data-testid="searchable-select-loading" /> : null}
                  {params.InputProps.endAdornment}
                </>
              ),
            },
          }}
        />
      )}
      renderOption={(props, option) => {
        const displayName = getOptionLabel(option);
        const subtitle = getOptionSubtitle?.(option);
        return (
          <li {...props} key={getOptionKey(option)}>
            <Box>
              <Box>{displayName}</Box>
              {subtitle && (
                <Box sx={{ fontSize: '0.75rem', color: 'text.secondary' }}>
                  {subtitle}
                </Box>
              )}
            </Box>
          </li>
        );
      }}
    />
  );
};
