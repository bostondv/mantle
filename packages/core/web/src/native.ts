// Zero-dependency bridge contract between the core web app and a native host shell (iOS / Android).
// Core never imports Capacitor or any native SDK; the mobile shell registers its implementation at startup.

export type NativeHapticKind = 'light' | 'medium' | 'success' | 'error';

export interface NativeBridge {
  platform: 'ios' | 'android';
  apiOrigin: string;
  getToken(): Promise<string | null> | string | null;
  onUnauthorized(): void;
  haptic?(kind: NativeHapticKind): void;
  openExternal?(url: string): Promise<void>;
  requestPushToken?(): Promise<{ platform: 'ios' | 'android'; token: string } | null>;
}

let activeBridge: NativeBridge | null = null;

/** Registers the active native shell bridge (or null to detach in tests). */
export function registerNativeBridge(bridge: NativeBridge | null): void {
  activeBridge = bridge;
}

/** Returns the registered native bridge, or null in web / PWA / frame browsers. */
export function getNativeBridge(): NativeBridge | null {
  return activeBridge;
}

/** True when running inside a native mobile shell that registered a bridge. */
export function isNativeApp(): boolean {
  return activeBridge !== null;
}

/** Triggers a best-effort native haptic feedback when supported by the registered bridge. */
export function triggerHaptic(kind: NativeHapticKind): void {
  try {
    activeBridge?.haptic?.(kind);
  } catch {
    /* haptics are best-effort */
  }
}

/** Resolves a relative API path against the native bridge's apiOrigin; returns path unchanged on web. */
export function resolveApiUrl(path: string): string {
  if (!activeBridge) return path;
  if (/^https?:\/\//i.test(path)) return path;
  const origin = activeBridge.apiOrigin.replace(/\/+$/, '');
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${origin}${normalized}`;
}
