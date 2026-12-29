// The Settings pages the core app defines, by the last part of their path (/settings/<id>). A product's Settings cards (startApp) may not
// reuse one: extensions.ts checks it before anything renders. pages.ts has the rest; this list is in the first screen's code.
export const CORE_SECTIONS: readonly string[] = ['profile', 'sync', 'apps', 'notifications', 'people', 'family', 'navigation', 'meals', 'devices', 'data', 'frame'];
