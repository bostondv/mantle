// Data: the nightly backup, a copy of everything, and who changed what in the household.
// Deleting the household is not offered here: the Worker has no route for it (it is a Durable Object call the front reaches).
import { useState } from 'preact/hooks';
import type { BackupNowResponse, BackupRecord, HouseholdLogEntry, HouseholdLogResponse } from '@fd/shared';
import { Button, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { refresh, useQuery } from '../../../data.ts';
import { demo } from '../../../layout.ts';
import { ago } from '../../../shell/format.ts';
import { failure, LOG, STATUS } from '../common.ts';
import type { PageProps } from '../pages.ts';
import { ActionRow, FailedRow, Group, LoadingRows, Nothing, Row } from '../rows.tsx';

/** Changes shown before "See all changes". */
const FEW = 5;

export default function Data({ household, status, isPrimary, primaryName }: PageProps) {
  const [busy, setBusy] = useState<'export' | 'backup' | null>(null);

  async function exportAll() {
    setBusy('export');
    try {
      const { blob, filename } = await api.file('/api/household/export');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename ?? 'mantle-export.json';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Export downloaded');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function backUp() {
    setBusy('backup');
    try {
      await api.post<BackupNowResponse>('/api/google/backup');
      toast('Backup saved to Drive');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusy(null);
      void refresh(STATUS);
    }
  }

  const up = status?.household.connected;
  return (
    <>
      {status?.available && !demo.value ? (
        <Group title="Backups">
          <Row lead="cloud" title="Nightly backup to Google Drive" sub={up ? backupLine(status.household.last_backup) : `Off until ${isPrimary ? 'you connect' : `${primaryName} connects`} Google in Sync`}>
            {up && isPrimary ? (
              <Button size="sm" loading={busy === 'backup'} onClick={() => void backUp()}>
                Back up now
              </Button>
            ) : null}
          </Row>
        </Group>
      ) : null}
      {demo.value ? null : (
        <Group title="Your copy" note="One file with everything the household keeps, except sign-in sessions. It holds everyone’s email address and your calendar links, so keep it private.">
          <ActionRow icon="download" label="Export everything" loading={busy === 'export'} onClick={() => void exportAll()} />
        </Group>
      )}
      <Changes names={new Map(household.members.map((m) => [m.id, m.name]))} />
    </>
  );
}

function backupLine(b: BackupRecord | null): string {
  if (!b) return 'No backup yet. The first one runs tonight.';
  if (!b.ok) return `Last backup failed ${ago(b.at)}`;
  const kept = b.files === undefined ? '' : ` · ${b.files} ${b.files === 1 ? 'file' : 'files'} in Drive`;
  return `Last backup ${ago(b.at)}${kept}`;
}

const FIELD: Record<string, string> = {
  name: 'name',
  timezone: 'time zone',
  location: 'weather place',
  calendar: 'calendar',
  grocery_list: 'grocery list',
  chores_list: 'chores list',
  meals_to_calendar: 'meal calendar',
  meals_calendar_slots: 'meal calendar slots',
  meal_times: 'meal times',
  meals_color: 'meal colour',
  nav: 'navigation',
  frame_family_settings: 'frame permissions',
  color: 'colour',
  kid: 'kid or adult',
  email: 'email',
  stars: 'stars',
};

/** One line per change: what it was, who made it, when. Never an email address (the Worker does not log them). */
function describe(e: HouseholdLogEntry, names: Map<string, string>): string {
  const d = (e.detail ?? {}) as Record<string, unknown>;
  const changed = Object.keys((d.changes as Record<string, unknown> | undefined) ?? {}).map((k) => FIELD[k] ?? k).join(', ');
  switch (e.action) {
    case 'settings.update':
      return `Changed the family ${changed}`;
    case 'pantry.update':
      return 'Changed the pantry staples';
    case 'member.add':
      return `Added ${String(d.name)}`;
    case 'member.update':
      return `Changed ${names.get(String(d.id)) ?? String(d.id)}: ${changed}`;
    case 'member.archive':
      return `Archived ${String(d.name)}`;
    case 'primary.transfer':
      return `Made ${names.get(String(d.to)) ?? String(d.to)} the primary member`;
    case 'member.invite':
      return `Invited ${d.new ? 'someone new' : (names.get(String(d.id)) ?? 'an adult')}`;
    case 'member.leave':
      return `${names.get(String(d.id)) ?? String(d.name ?? 'Someone')} left the household`;
    case 'household.create':
      return 'Set up the household';
    case 'plan.set':
      return 'Changed the plan';
    case 'import':
      return 'Loaded the household file';
    default:
      return e.action;
  }
}

/** Changes no member made. */
const NOBODY: Record<string, string> = { import: 'Import', billing: 'Billing', setup: 'Setup' };

function Changes({ names }: { names: Map<string, string> }) {
  const q = useQuery<HouseholdLogResponse>(LOG, { poll: false });
  const [all, setAll] = useState(false);
  const entries = q.data.value?.entries;
  const shown = all ? entries : entries?.slice(0, FEW);
  return (
    <Group title="Recent changes">
      {entries && shown ? (
        entries.length ? (
          <>
            {shown.map((e) => (
              <Row key={e.id} title={describe(e, names)} sub={`${names.get(e.by) ?? NOBODY[e.by] ?? e.by.replace(/^frame:/, '')} · ${ago(e.at)}`} />
            ))}
            {entries.length > shown.length ? <ActionRow icon="history" label="See all changes" onClick={() => setAll(true)} /> : null}
          </>
        ) : (
          <Nothing>Nothing has changed yet.</Nothing>
        )
      ) : q.error.value ? (
        <FailedRow what="the changes" retry={() => void q.refresh()} />
      ) : (
        <LoadingRows n={3} />
      )}
    </Group>
  );
}
