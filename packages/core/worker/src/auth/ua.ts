/** Short, human summary of a User-Agent for the Devices list and the approve screen ("Safari on iPhone"). */
export function summarizeUserAgent(ua: string | null | undefined): string {
  if (!ua) return 'Unknown device';
  const device = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? /; wv\)/.test(ua)
          ? 'Android WebView'
          : 'Android'
        : /Macintosh|Mac OS X/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux|CrOS/.test(ua)
              ? 'Linux'
              : null;
  if (device === 'Android WebView') return device;
  const browser = /EdgA?\/|Edg\//.test(ua)
    ? 'Edge'
    : /FxiOS|Firefox\//.test(ua)
      ? 'Firefox'
      : /CriOS|Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : null;
  if (browser && device) return `${browser} on ${device}`;
  return browser ?? device ?? 'Unknown device';
}

/** "Morgan's iPhone" for a phone session name. */
export function phoneDeviceName(memberName: string, ua: string | null | undefined): string {
  const s = summarizeUserAgent(ua);
  const device = s.includes(' on ') ? s.split(' on ')[1]! : 'browser';
  return `${memberName}'s ${device}`;
}
