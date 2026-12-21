/**
 * Event ids the client sees: `<base64url(calendarId)>.<event id>`. The event id is the Google (or mock) id, or
 * `<series>@<day>` for one occurrence. The calendar is in the id so PATCH and DELETE reach the calendar the event is
 * in. A base64url segment never holds '.' or '@', so both separators are unambiguous.
 */

const b64 = (s: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

function unb64(s: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  const std = s.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const bytes = Uint8Array.from(atob(std + '='.repeat((4 - (std.length % 4)) % 4)), (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

export function encodeEventId(calendarId: string, eventId: string): string {
  return `${b64(calendarId)}.${eventId}`;
}

/** The calendar and event behind a client id, or null for anything this app did not make (the re-encoded form must match). */
export function decodeEventId(id: string): { calendarId: string; eventId: string } | null {
  const dot = id.indexOf('.');
  if (dot <= 0) return null;
  const calendarId = unb64(id.slice(0, dot));
  const eventId = id.slice(dot + 1);
  if (!calendarId || !/^[A-Za-z0-9_@-]{1,200}$/.test(eventId)) return null;
  if (encodeEventId(calendarId, eventId) !== id) return null;
  return { calendarId, eventId };
}

/** The series or event id of an event id (drops the `@<day>` of an occurrence). */
export const eventMaster = (eventId: string): string => eventId.split('@')[0]!;
