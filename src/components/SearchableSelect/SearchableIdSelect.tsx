import { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { SearchableSelect, type SearchableSelectProps } from './SearchableSelect';

export interface SearchableIdSelectProps<T>
  extends Omit<SearchableSelectProps<T>, 'value' | 'onChange' | 'getOptionKey'> {
  /**
   * Id of the applied selection ('' or undefined when there is none). It alone decides what the
   * control shows, so a selection cleared or set elsewhere (filter badges, Clear All, the URL)
   * never leaves a stale option on screen.
   */
  value: string | undefined;
  /** Called with the picked option's id, or '' when the selection is cleared */
  onChange: (id: string) => void;
  /** Returns the id an option is selected by (what onChange reports); options are told apart by it */
  getOptionId: (option: T) => string;
  /** Looks up the option for an id that was not picked in this control, e.g. one from the URL */
  resolveOption: (id: string) => Promise<T | null>;
  /**
   * Stable function (wrap in useCallback) that builds the option shown for an id the lookup has
   * not matched: while it runs, when it finds nothing and when it fails.
   */
  getFallbackOption: (id: string) => T;
  /**
   * Called with the option a pick or the lookup matched to the value, and with null when the
   * user clears the control. A value cleared elsewhere does not call it, so compare ids before use.
   */
  onSelectedChange?: (option: T | null) => void;
}

/**
 * SearchableSelect driven by an id string instead of an option object, for filters whose
 * applied value is an id.
 */
export const SearchableIdSelect = <T,>({
  value,
  onChange,
  getOptionId,
  resolveOption,
  getFallbackOption,
  onSelectedChange,
  ...selectProps
}: SearchableIdSelectProps<T>) => {
  const [selected, setSelected] = useState<T | null>(null);
  const matched = value && selected !== null && getOptionId(selected) === value ? selected : null;
  const isMatched = matched !== null;
  const fallback = useMemo(() => (value ? getFallbackOption(value) : null), [value, getFallbackOption]);

  // Effect events read the latest callbacks, so new ones from the caller don't repeat the lookup
  const lookUp = useEffectEvent((id: string) => resolveOption(id));
  const takeLookedUp = useEffectEvent((id: string, option: T | null) => {
    if (option && getOptionId(option) === id) {
      setSelected(option);
      onSelectedChange?.(option);
    }
  });

  // Look up an id that does not match the option picked here
  useEffect(() => {
    if (!value || isMatched) return;
    let aborted = false;
    lookUp(value)
      .then((option) => {
        if (!aborted) takeLookedUp(value, option);
      })
      .catch((err: unknown) => {
        console.error('Failed to resolve the selected option:', err);
      });
    return () => {
      aborted = true;
    };
  }, [value, isMatched]);

  const handleChange = useCallback(
    (option: T | null) => {
      setSelected(option);
      onSelectedChange?.(option);
      onChange(option ? getOptionId(option) : '');
    },
    [onChange, onSelectedChange, getOptionId]
  );

  return (
    <SearchableSelect<T>
      {...selectProps}
      value={matched ?? fallback}
      onChange={handleChange}
      getOptionKey={getOptionId}
    />
  );
};
