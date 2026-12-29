// This frame (a frame, or a kid's phone): this device's name, screensaver timing, sleep schedule and brightness (kept by the
// Worker per session, applied by device/DeviceEffects.tsx), and unpairing it. Every change saves as it is made.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { DevicesResponse, IdleMinutes } from '@fd/shared';
import { Button, Sheet, toast } from '@fd/ui';
import { api, ApiError } from '../../../api.ts';
import { useQuery } from '../../../data.ts';
import { deviceSettings, loadDeviceSettings, saveDeviceSettings } from '../../../device/settings.ts';
import { DEVICES, FAILED } from '../common.ts';
import { ActionRow, FieldRow, Group, LoadingRows, SelectRow, ToggleRow } from '../rows.tsx';
import rows from '../rows.module.css';
import styles from '../Settings.module.css';

const IDLE_MINUTES = [1, 2, 3, 5, 10, 15, 30, 60];
/** "Never", then "After N minutes" for each choice. */
const IDLE_OPTIONS: { value: string; label: string }[] = [
  { value: '0', label: 'Never' },
  ...IDLE_MINUTES.map((m) => ({ value: String(m), label: m === 60 ? 'After 1 hour' : `After ${m} minute${m === 1 ? '' : 's'}` })),
];

/** The sleep window when it is first switched on. */
const DEFAULT_SLEEP = { from: '22:00', to: '06:30' };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export default function ThisFrame() {
  const devices = useQuery<DevicesResponse>(DEVICES, { poll: false });
  const [unpairing, setUnpairing] = useState(false);
  const [unpairBusy, setUnpairBusy] = useState(false);
  const settings = deviceSettings.value;

  useEffect(() => {
    loadDeviceSettings().catch(() => {
      toast('Couldn’t load this frame’s settings', { kind: 'error' });
    });
  }, []);

  const save = async (patch: Parameters<typeof saveDeviceSettings>[0], done: string) => {
    try {
      await saveDeviceSettings(patch);
      toast(done);
      return true;
    } catch {
      toast(FAILED, { kind: 'error' });
      return false;
    }
  };

  const saveTime = async (end: 'sleep_from' | 'sleep_to', time: string) => {
    if (!TIME.test(time)) return false;
    // the other end as it stands now, with a change still on its way
    const other = deviceSettings.value?.[end === 'sleep_from' ? 'sleep_to' : 'sleep_from'];
    if (time === other) {
      toast('The two times need to differ.', { kind: 'error' });
      return false;
    }
    return save({ [end]: time }, 'Sleep schedule saved');
  };

  const unpair = async () => {
    setUnpairing(false);
    const self = devices.data.value?.devices.find((d) => d.current);
    if (!self) {
      toast('Couldn’t unpair this frame', { kind: 'error' });
      return;
    }
    setUnpairBusy(true);
    try {
      await api.del(`/api/devices/${self.id}`);
      location.href = '/pair';
    } catch (err) {
      setUnpairBusy(false);
      toast(err instanceof ApiError && err.status === 403 ? 'Only the frame itself can unpair' : 'Couldn’t unpair this frame', { kind: 'error' });
    }
  };

  const sleepOn = !!settings && settings.sleep_from !== null && settings.sleep_to !== null;
  return (
    <>
      {settings ? (
        <>
          <Group note="Only this frame changes these.">
            <FieldRow title="Device name" value={settings.name} maxLength={40} onSave={(name) => save({ name }, 'Frame renamed')} />
            <SelectRow title="Screensaver" sub="Photos, once the screen is untouched" value={String(settings.screensaver_minutes)} options={IDLE_OPTIONS} onValue={(v) => void save({ screensaver_minutes: Number(v) as IdleMinutes }, 'Screensaver saved')} />
            <SelectRow title="Dim the screen" sub="To 25%, over the screensaver" value={String(settings.dim_minutes)} options={IDLE_OPTIONS} onValue={(v) => void save({ dim_minutes: Number(v) as IdleMinutes }, 'Dim time saved')} />
            <SelectRow title="Screen off" sub="Dark until a touch" value={String(settings.off_minutes)} options={IDLE_OPTIONS} onValue={(v) => void save({ off_minutes: Number(v) as IdleMinutes }, 'Screen off time saved')} />
            <BrightnessRow value={settings.brightness} onSave={(brightness) => void save({ brightness }, 'Brightness saved')} />
          </Group>
          <Group>
            <ToggleRow
              title="Sleep schedule"
              sub="Dark between these times. A tap wakes it for a minute."
              checked={sleepOn}
              onChange={(on) =>
                void save(on ? { sleep_from: DEFAULT_SLEEP.from, sleep_to: DEFAULT_SLEEP.to } : { sleep_from: null, sleep_to: null }, on ? 'Sleep schedule on' : 'Sleep schedule off')
              }
            />
            {sleepOn ? (
              <>
                <FieldRow type="time" title="From" value={settings.sleep_from!} onSave={(v) => saveTime('sleep_from', v)} />
                <FieldRow type="time" title="To" value={settings.sleep_to!} onSave={(v) => saveTime('sleep_to', v)} />
              </>
            ) : null}
          </Group>
        </>
      ) : (
        <Group>
          <LoadingRows n={5} />
        </Group>
      )}

      <Group note="It is signed out, and you can pair it again later.">
        <ActionRow icon="log-out" label="Unpair this frame" danger loading={unpairBusy} onClick={() => setUnpairing(true)} />
      </Group>

      {unpairing ? (
        <Sheet
          title="Unpair this frame?"
          onClose={() => setUnpairing(false)}
          footer={
            <>
              <Button size="lg" variant="ghost" onClick={() => setUnpairing(false)}>
                Cancel
              </Button>
              <Button size="lg" variant="danger" onClick={() => void unpair()}>
                Unpair
              </Button>
            </>
          }
        >
          <p class={styles.sheetBody}>This frame is signed out and shows the pairing code. Pair it again to use it.</p>
        </Sheet>
      ) : null}
    </>
  );
}

/**
 * The brightness slider. The value follows the keyboard or the finger at once; the save waits until the slider has been still
 * for half a second, so a run of key presses is one save, and the last value is the one kept.
 */
function BrightnessRow({ value, onSave }: { value: number; onSave: (brightness: number) => void }) {
  const [v, setV] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const change = (next: number) => {
    setV(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      if (next !== value) onSave(next);
    }, 500);
  };

  return (
    <div class={`${rows.row} ${rows.stack}`}>
      <label class={rows.rangeLabel} for="frame-brightness">
        <b>Brightness</b> <span>{v}%</span>
      </label>
      <input class={rows.range} id="frame-brightness" type="range" min={20} max={100} step={5} value={v} onInput={(e) => change(Number(e.currentTarget.value))} />
    </div>
  );
}
