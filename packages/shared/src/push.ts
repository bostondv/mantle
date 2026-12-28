/** Native mobile push notification platform. */
export type PushPlatform = 'ios' | 'android';

/** Categories a member can toggle independently. */
export type PushCategory = 'calendar' | 'chores' | 'meals' | 'lists';

/** How a member gets the host's own notices (worker push/notice.ts). */
export type NoticeChannel = 'push' | 'email' | 'both';

/** Per-member push notification preferences. */
export interface PushPrefs {
  enabled: boolean;
  calendar: boolean;
  chores: boolean;
  meals: boolean;
  lists: boolean;
}

/** GET /api/push/prefs and PATCH /api/push/prefs response. */
export interface PushPrefsResponse extends PushPrefs {
  device_count: number;
  configured: boolean;
  /** the host's notice category and this member's choice: only when the host declares one and names this member */
  notice?: { id: string; title: string; help: string; channel: NoticeChannel };
}

/** POST /api/push/register request body. */
export interface PushRegisterBody {
  platform: PushPlatform;
  token: string;
  device_name?: string;
}

/** DELETE /api/push/register request body. */
export interface PushUnregisterBody {
  token: string;
}

/** POST /api/push/register response. */
export interface PushRegisterResponse {
  ok: true;
  id: string;
  device_count: number;
}

/** DELETE /api/push/register response. */
export interface PushUnregisterResponse {
  ok: true;
  removed: boolean;
  device_count: number;
}
