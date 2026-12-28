import type { DemoInfo } from './household.ts';

export type SessionKind = 'phone' | 'frame';

/**
 * What a session may do. primary: the one adult who runs the household's Google duties and can transfer the role.
 * adult: an adult on a phone or laptop (household basics, their own Google connection). frame: everyone else
 * (a wall frame, or a session whose member is not an adult).
 */
export type Role = 'primary' | 'adult' | 'frame';

/** GET /api/auth/me */
export interface MeResponse {
  kind: SessionKind;
  member_id: string | null;
  role: Role;
  device_name: string;
  /** true when the Worker allows the local "Sign in as" buttons */
  dev_signin: boolean;
  /** set only for a demo household: when it is deleted, and the host's link */
  demo?: DemoInfo;
}

/** POST /api/auth/dev-signin (ENV=local only) */
export interface DevSigninRequest {
  member_id: string;
}

/** POST /api/auth/pair/start (unauthenticated: /pair for a frame, /signin/device for another phone or laptop) */
export interface PairStartResponse {
  pairing_id: string;
  /** 6 digits shown on the new device */
  code: string;
  expires_at: number;
  /** same-origin URL encoded in the QR: /pair/approve?code=123456 */
  qr_url: string;
}
/** GET /api/auth/pair/poll (new device, uses its pairing secret cookie). When 'approved' it POSTs /api/auth/pair/claim. */
export interface PairPollResponse {
  status: 'pending' | 'approved' | 'claimed' | 'expired';
}
/**
 * GET /api/auth/pair/preview?code= (signed in): what the approver sees. user_agent is a summary ("Safari on iPhone").
 * default_kind is the approver's starting choice: 'frame' when the code came from /pair, 'phone' from /signin.
 */
export interface PairPreviewResponse {
  user_agent: string | null;
  approx_location: string | null;
  created_at: number;
  default_kind: SessionKind;
}
/**
 * POST /api/auth/pair/approve (signed in). 'phone' signs the new device in as the approver (30 days).
 * 'frame' makes a shared frame (1 year) and needs a name.
 */
export type PairApproveRequest = { code: string; kind: 'phone' } | { code: string; kind: 'frame'; device_name: string };

export interface DeviceInfo {
  id: string;
  kind: SessionKind;
  member_id: string | null;
  device_name: string;
  user_agent: string | null;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  current: boolean;
}
/** GET /api/devices ; DELETE /api/devices/:id revokes */
export interface DevicesResponse {
  devices: DeviceInfo[];
}

/** DELETE /api/devices/:id */
export interface RevokeDeviceResponse {
  ok: true;
  /** true when the caller revoked their own session */
  signed_out: boolean;
}

/** Minutes without a touch before a frame dims, starts the screensaver or turns its screen off. 0: never. */
export type IdleMinutes = 0 | 1 | 2 | 3 | 5 | 10 | 15 | 30 | 60;

/**
 * GET /api/devices/me/settings, PATCH /api/devices/me/settings (any part of it). Per session, kept in KV (`device:<id>`),
 * so it survives reloads. `name` is also the session's device name in the device list. sleep_from and sleep_to are 'HH:MM'
 * in the household zone (the window dims the screen to black; it may cross midnight), both null when the schedule is off.
 * dim_minutes / screensaver_minutes / off_minutes default to 1 / 5 / 10. brightness is 20..100 (the software dim overlay: 100 is no dimming).
 */
export interface DeviceSettings {
  name: string;
  /** Idle minutes (since the last touch) until the screen dims. 0: never. */
  dim_minutes: IdleMinutes;
  /** Idle minutes until the photo screensaver starts. 0: never. */
  screensaver_minutes: IdleMinutes;
  /** Idle minutes until the screen goes dark (touch still wakes it). 0: never. */
  off_minutes: IdleMinutes;
  sleep_from: string | null;
  sleep_to: string | null;
  brightness: number;
}
/** PATCH /api/devices/me/settings: any of the fields. */
export type PatchDeviceSettingsRequest = Partial<DeviceSettings>;
