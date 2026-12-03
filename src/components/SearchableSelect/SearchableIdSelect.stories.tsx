import type { Meta, StoryObj } from '@storybook/react-vite';
import { useCallback, useState } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { SearchableIdSelect } from './SearchableIdSelect';

interface Definition {
  id: string;
  name: string;
}

const DEFINITIONS: Definition[] = [
  { id: 'order-ingredients', name: 'Order Ingredients' },
  { id: 'prepare-dough', name: 'Prepare Dough' },
  { id: 'bake-bread', name: 'Bake Bread' },
  { id: 'deliver', name: 'Deliver' },
];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const meta: Meta<typeof SearchableIdSelect<Definition>> = {
  title: 'Components/SearchableIdSelect',
  component: SearchableIdSelect<Definition>,
  parameters: {
    layout: 'centered',
  },
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof SearchableIdSelect<Definition>>;

/**
 * Holds the applied id like a table filter does; the buttons change it from outside the control,
 * as a filter badge, Clear All or the URL would.
 */
const InteractiveSearchableIdSelect = ({
  initialId = '',
  lookupDelay = 300,
}: {
  initialId?: string;
  lookupDelay?: number;
}) => {
  const [id, setId] = useState(initialId);

  const fetchOptions = useCallback(async (search: string) => {
    await wait(200);
    const query = search.toLowerCase();
    return DEFINITIONS.filter((d) => d.name.toLowerCase().includes(query) || d.id.includes(query));
  }, []);

  const resolveOption = useCallback(
    async (definitionId: string) => {
      await wait(lookupDelay);
      return DEFINITIONS.find((d) => d.id === definitionId) ?? null;
    },
    [lookupDelay]
  );

  const getFallbackOption = useCallback(
    (definitionId: string): Definition => ({ id: definitionId, name: '' }),
    []
  );

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, width: 300 }}>
      <SearchableIdSelect<Definition>
        value={id}
        onChange={setId}
        getOptionId={(d) => d.id}
        resolveOption={resolveOption}
        getFallbackOption={getFallbackOption}
        fetchOptions={fetchOptions}
        getOptionLabel={(d) => d.name || d.id}
        getOptionSubtitle={(d) => (d.name ? d.id : undefined)}
        label="Definition"
      />
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button size="small" onClick={() => setId('')}>
          Clear from outside
        </Button>
        <Button size="small" onClick={() => setId('bake-bread')}>
          Set bake-bread
        </Button>
        <Button size="small" onClick={() => setId('unknown-id')}>
          Set unknown id
        </Button>
      </Box>
      <Typography variant="caption" color="text.secondary">
        Applied id: {JSON.stringify(id)}
      </Typography>
    </Box>
  );
};

export const Default: Story = {
  render: () => <InteractiveSearchableIdSelect />,
};

/** An id applied from outside: the control looks up its option and shows its name */
export const WithAppliedId: Story = {
  render: () => <InteractiveSearchableIdSelect initialId="prepare-dough" />,
};

/** While a slow lookup runs, the control shows the id itself */
export const SlowLookup: Story = {
  render: () => <InteractiveSearchableIdSelect initialId="prepare-dough" lookupDelay={3000} />,
};

/** An id the lookup does not find stays visible and can be cleared */
export const UnknownId: Story = {
  render: () => <InteractiveSearchableIdSelect initialId="unknown-id" />,
};
