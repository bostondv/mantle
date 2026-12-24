// The Settings sections the core app defines, in page order (Settings.tsx). A product's Settings cards (startApp) may not reuse
// one of these ids: extensions.ts checks it before anything renders.
export const SECTIONS = [
  { id: 'you', label: 'You' },
  { id: 'household', label: 'Household' },
  { id: 'calendars', label: 'Calendars' },
  { id: 'household-google', label: 'Household Google' },
  { id: 'pantry', label: 'Pantry' },
  { id: 'devices', label: 'Devices' },
  { id: 'connected-apps', label: 'Connected apps' },
  { id: 'data', label: 'Data' },
] as const;

export const CORE_SECTIONS: readonly string[] = SECTIONS.map((s) => s.id);
