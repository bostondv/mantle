// Ladle stories for @fd/ui. Use the width control in Ladle's toolbar for phone (390) and tablet (820) sizes.
import { useState } from 'preact/hooks';
import {
  Avatar, AvatarStack, Button, Card, Check, Chip, EmptyState, IconButton, Icon, Segmented, SectionLabel, Select, Sheet, Skeleton, Spinner,
  Stepper, TextArea, TextField, toast, Toggle, WhoIsAdding, personStyle, personVars,
} from './index.ts';

const people = [
  { id: 'morgan', name: 'Morgan', color: '#2F63C9' },
  { id: 'jamie', name: 'Jamie', color: '#BF3970' },
  { id: 'nora', name: 'Nora', color: '#1D8A5E' },
  { id: 'felix', name: 'Felix', color: '#C97E12' },
];
const Pad = ({ children }: { children: preact.ComponentChildren }) => (
  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, padding: 24, alignItems: 'center' }}>{children}</div>
);

export const Buttons = () => (
  <Pad>
    <Button variant="primary">Primary</Button>
    <Button>Secondary</Button>
    <Button variant="ghost">Ghost</Button>
    <Button variant="danger" icon="trash-2">Delete</Button>
    <Button variant="primary" icon="plus" size="sm">Small</Button>
    <Button variant="primary" size="lg">Large</Button>
    <Button disabled>Disabled</Button>
    <IconButton icon="plus" aria-label="Add" />
    <IconButton icon="x" aria-label="Close" variant="ghost" />
    <IconButton icon="settings" aria-label="Settings" variant="dark" size="lg" />
  </Pad>
);

/** Each pair is idle then loading: the two must be the same size. */
export const LoadingButtons = () => (
  <>
    {(['primary', 'secondary', 'dark', 'ghost', 'danger'] as const).map((variant) => (
      <Pad key={variant}>
        {(['sm', 'md', 'lg'] as const).map((size) => (
          <>
            <Button variant={variant} size={size} icon="check">{variant} {size}</Button>
            <Button variant={variant} size={size} icon="check" loading>{variant} {size}</Button>
          </>
        ))}
      </Pad>
    ))}
    {(['secondary', 'ghost', 'dark'] as const).map((variant) => (
      <Pad key={variant}>
        {(['sm', 'md', 'lg'] as const).map((size) => (
          <>
            <IconButton icon="trash-2" variant={variant} size={size} aria-label={`Delete, ${variant} ${size}`} />
            <IconButton icon="trash-2" variant={variant} size={size} aria-label={`Deleting, ${variant} ${size}`} loading />
          </>
        ))}
      </Pad>
    ))}
  </>
);

export const Avatars = () => (
  <Pad>
    {(['xs', 'sm', 'md', 'lg'] as const).map((s) => (
      <Avatar member={people[0]!} size={s} />
    ))}
    <AvatarStack members={people} />
    <AvatarStack members={people} size="md" spread off={['Felix']} />
    <AvatarStack members={people} max={2} />
  </Pad>
);

export const PersonVars = () => <pre style={{ padding: 24 }}>{JSON.stringify(personVars('#2F63C9'), null, 2)}</pre>;

export const SegmentedAndChips = () => {
  const [v, setV] = useState('week');
  const [sel, setSel] = useState(false);
  return (
    <Pad>
      <Segmented
        label="View"
        value={v}
        onChange={setV}
        options={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]}
      />
      <Chip>Neutral</Chip>
      <Chip member={people[1]!}>Jamie</Chip>
      <Chip member={people[2]!} selected icon="star">Nora</Chip>
      <Chip size="md" onClick={() => setSel(!sel)} selected={sel}>Toggle me</Chip>
    </Pad>
  );
};

export const Cards = () => (
  <div style={{ padding: 24, display: 'grid', gap: 16, maxWidth: 520 }}>
    <Card><SectionLabel>Tonight</SectionLabel><b style={{ fontSize: 21 }}>Fajitas</b></Card>
    <Card pad={false}><div style={{ padding: 16 }}>No padding card</div></Card>
  </div>
);

export const Controls = () => {
  const [c, setC] = useState(false);
  const [t, setT] = useState(true);
  const [n, setN] = useState(4);
  return (
    <Pad>
      <div style={personStyle('#BF3970')}><Check checked={c} onChange={setC} label="Feed the cat" /></div>
      <div style={personStyle('#1D8A5E')}><Check checked size="lg" label="Done" /></div>
      <Toggle checked={t} onChange={setT} label="All day" />
      <Stepper value={n} onChange={setN} min={1} max={12} label="Servings" />
    </Pad>
  );
};

export const Fields = () => {
  const [v, setV] = useState('');
  return (
    <div style={{ padding: 24, display: 'grid', gap: 16, maxWidth: 420 }}>
      <TextField label="Title" placeholder="Swim meet" value={v} onValue={setV} hint="What is it?" />
      <TextField label="Email" error="Enter a valid email" value="nope" />
      <TextArea label="Notes" placeholder="Anything else" />
      <Select label="Calendar" options={[{ value: 'family', label: 'Family' }, { value: 'morgan', label: 'Morgan' }]} value="family" />
    </div>
  );
};

export const Sheets = () => {
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState<string | null>('jamie');
  return (
    <Pad>
      <Button variant="primary" onClick={() => setOpen(true)}>Open sheet</Button>
      {open ? (
        <Sheet
          title="New event"
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button size="lg" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button size="lg" variant="primary" onClick={() => setOpen(false)}>Save</Button>
            </>
          }
        >
          <div style={{ display: 'grid', gap: 16 }}>
            <TextField label="Title" autofocus />
            <WhoIsAdding members={people} value={who} onChange={setWho} deviceName="Kitchen frame" />
          </div>
        </Sheet>
      ) : null}
    </Pad>
  );
};

export const FullSheet = () => {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState('');
  return (
    <Pad>
      <Button variant="primary" onClick={() => setOpen(true)}>Open full sheet</Button>
      {open ? (
        <Sheet
          title="Edit recipe"
          subtitle="Changes save when you tap Save"
          size="full"
          dirty={v !== ''}
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button size="lg" variant="ghost" onClick={() => setOpen(false)}>Delete</Button>
              <Button size="lg" variant="primary" onClick={() => setOpen(false)}>Save recipe</Button>
            </>
          }
        >
          <div style={{ display: 'grid', gap: 16 }}>
            <TextField label="Title (type to make the sheet dirty)" value={v} onValue={setV} />
            {Array.from({ length: 12 }, (_, i) => <TextField key={i} label={`Field ${i + 1}`} />)}
          </div>
        </Sheet>
      ) : null}
    </Pad>
  );
};

export const Toasts = () => (
  <Pad>
    <Button onClick={() => toast('Saved')}>Info</Button>
    <Button onClick={() => toast('Could not save', { kind: 'error' })}>Error</Button>
    <Button onClick={() => toast('Chore deleted', { action: { label: 'Undo', onClick: () => toast('Restored', { kind: 'success' }) } })}>With undo</Button>
  </Pad>
);

export const EmptyAndLoading = () => (
  <div style={{ padding: 24, maxWidth: 480 }}>
    <EmptyState icon="list" title="No lists yet" action={<Button variant="primary" icon="plus">New list</Button>}>
      Lists from Google Tasks show up here.
    </EmptyState>
    <Pad><Spinner /><Icon name="check" /></Pad>
    <div style={{ display: 'grid', gap: 10 }}>
      <Skeleton height={22} width="50%" />
      <Skeleton height={64} radius={16} />
      <Skeleton height={64} radius={16} />
    </div>
  </div>
);
