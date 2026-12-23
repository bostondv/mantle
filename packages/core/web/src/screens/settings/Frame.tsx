// Settings on a frame (and any session that is not an adult): this device's name, screensaver timing, sleep schedule and
// brightness (kept by the Worker per session, applied by device/DeviceEffects.tsx), the weather place (read only), a note
// on where household settings live, and unpairing this frame.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { DevicesResponse, HouseholdResponse, IdleMinutes } from '@fd/shared';
import { Button, Card, Select, Sheet, Skeleton, TextField, Toggle, toast } from '@fd/ui';
import { api, ApiError } from '../../api.ts';
import { useQuery } from '../../data.ts';
import { deviceSettings, loadDeviceSettings, saveDeviceSettings } from '../../device/settings.ts';
import { DEVICES, FAILED, HOUSEHOLD } from './common.ts';
import styles from './Settings.module.css';

const IDLE_MINUTES = [1, 2, 3, 5, 10, 15, 30, 60];
/** "Never", then "After N minutes" for each choice. */
const IDLE_OPTIONS: { value: string; label: string }[] = [
  { value: '0', label: 'Never' },
  ...IDLE_MINUTES.map((m) => ({ value: String(m), label: m === 60 ? 'After 1 hour' : `After ${m} minute${m === 1 ? '' : 's'}` })),
];

/** The sleep window when it is first switched on. */
const DEFAULT_SLEEP = { from: '22:00', to: '06:30' };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The frame's own settings. Every change saves at once (the brightness on release, so the slider does not save per pixel). */
export function FrameSettings() {
  const household = useQuery<HouseholdResponse>(HOUSEHOLD, { poll: false });
  const devices = useQuery<DevicesResponse>(DEVICES, { poll: false });
  const [unpairing, setUnpairing] = useState(false);
  const [unpairBusy, setUnpairBusy] = useState(false);
  const settings = deviceSettings.value;

  useEffect(() => {
    loadDeviceSettings().catch(() => {
      toast('Couldn’t load this frame’s settings', { kind: 'error' });
    });
  }, []);

  const save = async (patch: Parameters<typeof saveDeviceSettings>[0], done?: string) => {
    try {
      await saveDeviceSettings(patch);
      if (done) toast(done);
    } catch {
      toast(FAILED, { kind: 'error' });
    }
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
  const place = household.data.value?.location.name;
  return (
    <div class={styles.frame}>
      <Card as="section" class={styles.card} id="frame">
        <h2>This frame</h2>
        <p>Its name, when the screensaver starts, when it dims and sleeps, and how bright it is. Only this frame changes these.</p>
        {settings ? (
          <>
            <NameField name={settings.name} onSave={(name) => save({ name }, 'Frame renamed')} />
            <div class={styles.rowField}>
              <Select
                label="Screensaver"
                value={String(settings.screensaver_minutes)}
                hint="Starts the photo screensaver after the screen has been untouched."
                options={IDLE_OPTIONS}
                onValue={(v) => void save({ screensaver_minutes: Number(v) as IdleMinutes }, 'Screensaver saved')}
              />
            </div>
            <div class={styles.rowField}>
              <Select
                label="Dim the screen"
                value={String(settings.dim_minutes)}
                hint="Dims to 25% after the screen has been untouched (over the screensaver)."
                options={IDLE_OPTIONS}
                onValue={(v) => void save({ dim_minutes: Number(v) as IdleMinutes }, 'Dim time saved')}
              />
            </div>
            <div class={styles.rowField}>
              <Select
                label="Screen off"
                value={String(settings.off_minutes)}
                hint="Turns the screen dark after the screen has been untouched. A touch wakes it."
                options={IDLE_OPTIONS}
                onValue={(v) => void save({ off_minutes: Number(v) as IdleMinutes }, 'Screen off time saved')}
              />
            </div>
            <div class={styles.switchRow}>
              <div>
                <b>Sleep schedule</b>
                <small>The screen goes dark between these times. A tap wakes it for a minute.</small>
              </div>
              <Toggle
                label="Sleep schedule"
                checked={sleepOn}
                onChange={(on) =>
                  void save(
                    on ? { sleep_from: DEFAULT_SLEEP.from, sleep_to: DEFAULT_SLEEP.to } : { sleep_from: null, sleep_to: null },
                    on ? 'Sleep schedule on' : 'Sleep schedule off',
                  )
                }
              />
            </div>
            {sleepOn ? <SleepTimes from={settings.sleep_from!} to={settings.sleep_to!} onSave={(from, to) => save({ sleep_from: from, sleep_to: to }, 'Sleep schedule saved')} /> : null}
            <BrightnessField value={settings.brightness} onSave={(brightness) => save({ brightness }, 'Brightness saved')} />
          </>
        ) : (
          <div class={styles.skel}>
            <Skeleton height={44} radius={12} />
            <Skeleton height={44} radius={12} />
          </div>
        )}
      </Card>

      <Card as="section" class={styles.card}>
        <h2>Weather</h2>
        <p>The place the weather is for. Set on a signed-in phone.</p>
        {place ? <p class={styles.saved}>Weather for <b>{place}</b></p> : <Skeleton height={28} width="60%" />}
      </Card>

      <Card as="section" class={styles.card}>
        <h2>Household settings</h2>
        <p>Use a signed-in phone to change household settings: the family, members, Google and devices.</p>
        <div class={styles.unpair}>
          <div>
            <b>Unpair this frame</b>
            <small>It is signed out, and you can pair it again later.</small>
          </div>
          <Button variant="danger" loading={unpairBusy} onClick={() => setUnpairing(true)}>
            Unpair
          </Button>
        </div>
      </Card>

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
    </div>
  );
}

export function NameField({ name, onSave }: { name: string; onSave: (name: string) => void }) {
  const [value, setValue] = useState(name);
  useEffect(() => setValue(name), [name]);
  const next = value.trim();
  return (
    <form
      class={styles.nameRow}
      onSubmit={(e) => {
        e.preventDefault();
        if (next && next !== name) onSave(next);
      }}
    >
      <TextField label="Device name" value={value} maxLength={40} onValue={setValue} />
      <Button type="submit" disabled={!next || next === name}>
        Save name
      </Button>
    </form>
  );
}

function SleepTimes({ from, to, onSave }: { from: string; to: string; onSave: (from: string, to: string) => void }) {
  const [a, setA] = useState(from);
  const [b, setB] = useState(to);
  useEffect(() => {
    setA(from);
    setB(to);
  }, [from, to]);
  const valid = TIME.test(a) && TIME.test(b) && a !== b;
  const changed = a !== from || b !== to;
  return (
    <form
      class={styles.times}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && changed) onSave(a, b);
      }}
    >
      <label class={styles.time}>
        <span>From</span>
        <input type="time" value={a} onChange={(e) => setA(e.currentTarget.value)} />
      </label>
      <label class={styles.time}>
        <span>To</span>
        <input type="time" value={b} onChange={(e) => setB(e.currentTarget.value)} />
      </label>
      <Button type="submit" disabled={!valid || !changed}>
        Save times
      </Button>
      {a === b ? <p class={styles.err} role="alert">The two times need to differ.</p> : null}
    </form>
  );
}

/**
 * The brightness slider. The value follows the keyboard or the finger at once; the save waits until the slider has been still
 * for half a second, so a run of key presses is one save, and the last value is the one kept.
 */
function BrightnessField({ value, onSave }: { value: number; onSave: (brightness: number) => void }) {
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
    <div class={styles.brightness}>
      <label for="frame-brightness">
        <b>Brightness</b> <span>{v}%</span>
      </label>
      <input id="frame-brightness" type="range" min={20} max={100} step={5} value={v} onInput={(e) => change(Number(e.currentTarget.value))} />
    </div>
  );
}
