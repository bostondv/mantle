// Family details: the family's name, the time zone its times are in, and the place its weather is for. Any adult changes them.
import { useState } from 'preact/hooks';
import { demo } from '../../../layout.ts';
import { saveHousehold, ZONES } from '../common.ts';
import type { PageProps } from '../pages.ts';
import { FieldRow, Group, OpenRow, SelectRow, Value } from '../rows.tsx';
import { PlaceSheet } from '../sheets/PlaceSheet.tsx';

export default function Family({ household }: PageProps) {
  const [placing, setPlacing] = useState(false);
  const zone = household.timezone;
  return (
    <Group>
      <FieldRow title="Family name" value={household.name} maxLength={60} onSave={(name) => saveHousehold({ name }, { name }, 'Family name saved')} />
      <SelectRow
        title="Time zone"
        value={zone}
        options={(ZONES.includes(zone) ? ZONES : [zone, ...ZONES]).map((z) => ({ value: z, label: z.replace(/_/g, ' ') }))}
        onValue={(timezone) => void saveHousehold({ timezone }, { timezone }, 'Time zone saved')}
      />
      {demo.value ? null : (
        <OpenRow title="Weather place" onClick={() => setPlacing(true)}>
          <Value>{household.location.name}</Value>
        </OpenRow>
      )}
      {placing ? <PlaceSheet place={household.location.name} close={() => setPlacing(false)} /> : null}
    </Group>
  );
}
