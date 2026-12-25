/**
 * Lucide icons used by the app. `npm run dev` / `npm run build` collect exactly these from `lucide-static` into
 * public/icons.svg (<symbol id="i-NAME">). To add an icon: append its Lucide name here, then use
 * <Icon name="NAME" /> from @fd/ui. Keep this array a plain list of string literals (the build script parses it).
 */
export const ICONS = [
  'house', 'calendar', 'square-check-big', 'list', 'utensils', 'image', 'moon', 'plus', 'check',
  'chevron-left', 'chevron-right', 'chevron-down', 'map-pin', 'clock', 'repeat', 'star', 'play', 'search', 'x',
  'lock', 'smartphone', 'mail', 'wifi', 'wifi-off', 'file-text', 'droplet', 'wind', 'timer', 'camera', 'link', 'type',
  'pencil', 'upload', 'minus', 'shopping-cart', 'sparkles', 'heart', 'book-open', 'users', 'mic',
  'sun', 'cloud-sun', 'cloud', 'cloud-rain', 'moon-star', 'menu', 'settings', 'trash-2', 'gift',
  'cloud-lightning', 'snowflake', 'cloud-fog', 'monitor', 'laptop', 'tablet', 'log-out', 'qr-code',
  'arrow-up', 'arrow-down', 'grip-vertical',
  'alarm-clock',
  'sticky-note', 'brush', 'pin', 'pin-off', 'undo-2', 'redo-2', 'eraser',
  'list-filter', 'sliders-horizontal', 'folder-plus', 'calendar-plus', 'cake',
  'arrow-up-down', 'list-plus', 'indent-increase', 'indent-decrease', 'corner-left-up',
  'user-plus', 'copy', 'download', 'package',
  'refresh-cw', 'plug', 'credit-card', 'database', 'history',
] as const;

export type IconName = (typeof ICONS)[number];

/** Mock icon name (design/mocks/shell.js) -> Lucide name, to translate the mocks. */
export const MOCK_ICON: Record<string, IconName> = {
  home: 'house', calendar: 'calendar', chores: 'square-check-big', list: 'list', meals: 'utensils', photos: 'image',
  moon: 'moon', plus: 'plus', check: 'check', left: 'chevron-left', right: 'chevron-right', chevron: 'chevron-down',
  pin: 'map-pin', clock: 'clock', repeat: 'repeat', star: 'star', play: 'play', search: 'search', x: 'x', lock: 'lock',
  phone: 'smartphone', mail: 'mail', wifi: 'wifi', note: 'file-text', drop: 'droplet', wind: 'wind', timer: 'timer',
  camera: 'camera', link: 'link', type: 'type', edit: 'pencil', share: 'upload', minus: 'minus', cart: 'shopping-cart',
  sparkle: 'sparkles', heart: 'heart', book: 'book-open', users: 'users', mic: 'mic', sun: 'sun', partly: 'cloud-sun',
  cloud: 'cloud', rain: 'cloud-rain', night: 'moon-star',
};
