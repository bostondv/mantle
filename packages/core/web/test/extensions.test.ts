// startApp's extension points (extensions.ts): what a product may add, what is refused before anything renders, the plan-limit and
// plan-ended answers, and the banner. Run with: npx tsx --test packages/core/web/test/extensions.test.ts (no DOM: the window is stubbed below).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

// The modules read the browser's globals at import. Only what they touch is stubbed; nothing here renders.
Object.assign(globalThis, {
  window: { addEventListener() {}, removeEventListener() {}, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
  location: { pathname: '/', search: '', origin: 'http://localhost', href: 'http://localhost/' },
  history: { pushState() {}, replaceState() {}, back() {} },
});

const ext = await import('../src/extensions.ts');
const router = await import('../src/router.ts');
const pages = await import('../src/screens/settings/pages.ts');
const { CORE_SECTIONS } = await import('../src/screens/settings/sections.ts');

const CORE = { routes: ['/', '/settings', '/lists/:id'], sheets: ['add-event'], settingsSections: ['profile', 'people'] };
const load = () => Promise.resolve({ default: () => null });

/** Registers, then puts the registry back to nothing for the next test. */
function start(options: Parameters<typeof ext.registerExtensions>[0]) {
  ext.registerExtensions(options, CORE);
}
function reset() {
  ext.registerExtensions({}, CORE);
}

describe('startApp extension points', () => {
  it('a product with nothing to add gets the core app as it is', () => {
    reset();
    assert.deepEqual(ext.extraRoutes(), []);
    assert.deepEqual(ext.extraSheets(), {});
    assert.deepEqual(ext.extraSettingsCards(), []);
  });

  it('keeps the routes, sheets and Settings cards it is given, in the order given', () => {
    const plan = load;
    const billing = load;
    start({
      routes: [{ pattern: '/settings/plan', nav: 'settings', load: plan }],
      sheets: { upgrade: load, 'plan-details': billing },
      settingsCards: [
        { id: 'plan', label: 'Plan and billing', load },
        { id: 'members-plus', label: 'More members', load },
      ],
    });
    assert.deepEqual(
      ext.extraRoutes().map((r) => r.pattern),
      ['/settings/plan'],
    );
    assert.deepEqual(Object.keys(ext.extraSheets()), ['upgrade', 'plan-details']);
    assert.deepEqual(
      ext.extraSettingsCards().map((c) => c.id),
      ['plan', 'members-plus'],
    );
    reset();
  });

  it('refuses a route the core already has, or one given twice', () => {
    assert.throws(() => start({ routes: [{ pattern: '/settings', load }] }), /route "\/settings" is already taken/);
    assert.throws(() => start({ routes: [{ pattern: '/plan', load }, { pattern: '/plan', load }] }), /route "\/plan" is already taken/);
    reset();
  });

  it('refuses a route without a leading slash or without code', () => {
    assert.throws(() => start({ routes: [{ pattern: 'plan', load }] }), /must start with \//);
    assert.throws(() => start({ routes: [{ pattern: '/plan', load: undefined as unknown as typeof load }] }), /needs a load function/);
    reset();
  });

  it('refuses a sheet name the core already uses', () => {
    assert.throws(() => start({ sheets: { 'add-event': load } }), /sheet "add-event" is already taken/);
    reset();
  });

  it('refuses a Settings card whose id is malformed, taken by the core, or has no label or code', () => {
    assert.throws(() => start({ settingsCards: [{ id: 'Plan', label: 'Plan', load }] }), /must be lower-case words joined by -/);
    assert.throws(() => start({ settingsCards: [{ id: 'plan billing', label: 'Plan', load }] }), /must be lower-case words joined by -/);
    assert.throws(() => start({ settingsCards: [{ id: 'people', label: 'People', load }] }), /section "people" is already taken/);
    assert.throws(() => start({ settingsCards: [{ id: 'plan', label: '  ', load }] }), /needs a label/);
    assert.throws(() => start({ settingsCards: [{ id: 'plan', label: 'Plan', load: undefined as unknown as typeof load }] }), /needs a load function/);
    assert.throws(() => start({ settingsCards: [{ id: 'plan', label: 'Plan', load, summary: 'Plus' as unknown as typeof load }] }), /summary needs a load function/);
    reset();
  });

  it('a refused start keeps what was registered before it', () => {
    start({ routes: [{ pattern: '/kept', load }] });
    assert.throws(() => start({ routes: [{ pattern: '/kept', load }, { pattern: '/settings', load }] }));
    assert.deepEqual(
      ext.extraRoutes().map((r) => r.pattern),
      ['/kept'],
    );
    reset();
  });

  it('the product routes match after the core ones: an address is matched once they are registered', () => {
    start({ routes: [{ pattern: '/settings/plan', load }] });
    router.reroute();
    assert.equal(router.match('/settings/plan').route?.pattern, '/settings/plan');
    assert.equal(router.match('/settings').route?.pattern, '/settings');
    reset();
    router.reroute();
    assert.equal(router.match('/settings/plan').route, null);
  });

  it('a Settings card has a page of its own at /settings/<id>, unless the product has a route there', () => {
    const settings = router.match('/settings').route?.load;
    start({ settingsCards: [{ id: 'plan', label: 'Plan and billing', load }] });
    assert.equal(router.match('/settings/plan').route?.load, settings, 'the Settings screen, which shows the page');
    start({ routes: [{ pattern: '/settings/plan', load }], settingsCards: [{ id: 'plan', label: 'Plan and billing', load }] });
    assert.equal(router.match('/settings/plan').route?.load, load);
    reset();
  });

  it('an unknown address matches nothing', () => {
    reset();
    assert.equal(router.match('/nowhere').route, null);
  });
});

describe('Settings pages', () => {
  it('every page is a core route on the one Settings screen, under a section no product card may take', () => {
    const settings = router.match('/settings').route?.load;
    for (const p of pages.PAGES) {
      assert.equal(router.match(p.path).route?.load, settings, p.path);
      assert.ok(CORE_SECTIONS.includes(p.path.split('/')[2]!), p.path);
      if (p.parent) assert.ok(pages.pageAt(p.parent), `${p.path} has a parent page`);
    }
  });

  it('search finds a setting by its own name or its page, every word of the query, in any case', () => {
    const paths = (q: string, google = true) => [...new Set(pages.findSettings(q, google).map((h) => h.path))];
    assert.deepEqual(paths('time zone'), ['/settings/family']);
    assert.deepEqual(paths('PANTRY'), ['/settings/meals/pantry']);
    assert.deepEqual(paths('disconnect google'), ['/settings/sync/google']);
    assert.ok(paths('calendar').includes('/settings/sync') && paths('calendar').includes('/settings/meals'));
    assert.deepEqual(paths('  '), []);
    assert.deepEqual(paths('zebra'), []);
  });

  it('search leaves out Google where the server has none, and finds a product page by its keywords', () => {
    assert.ok(!pages.findSettings('google account', false).length);
    start({ settingsCards: [{ id: 'plan', label: 'Plan and billing', load, keywords: ['Invoices'] }] });
    assert.deepEqual(pages.findSettings('invoices', true), [{ label: 'Invoices', page: 'Plan and billing', path: '/settings/plan' }]);
    reset();
  });
});

describe('plan limit answer', () => {
  it('the default says the plan is full (a toast), and never throws', () => {
    reset();
    assert.doesNotThrow(() => ext.reportPlanLimit({ error: 'plan_limit', limit: 'photo_bytes', plan: 'trial', max: 25_000_000_000 }));
  });

  it('a product onLimit receives the refusal exactly as the Worker sent it', () => {
    const seen: unknown[] = [];
    start({ onLimit: (r) => void seen.push(r) });
    const refusal = { error: 'plan_limit' as const, limit: 'ai_imports_per_month' as const, plan: 'plus' as const, max: 200 };
    ext.reportPlanLimit(refusal);
    ext.reportPlanLimit({ error: 'plan_limit', feature: 'google_tasks', plan: 'trial' });
    assert.deepEqual(seen, [refusal, { error: 'plan_limit', feature: 'google_tasks', plan: 'trial' }]);
    reset();
  });

  it('a start without onLimit puts the default back (a previous product handler is not kept)', () => {
    const seen: unknown[] = [];
    start({ onLimit: (r) => void seen.push(r) });
    reset();
    ext.reportPlanLimit({ error: 'plan_limit', limit: 'frames', plan: 'plus', max: 1 });
    assert.deepEqual(seen, []);
  });

  it('refuses an onLimit that is not a function', () => {
    assert.throws(() => start({ onLimit: 'nope' as unknown as () => void }), /onLimit must be a function/);
    reset();
  });
});

describe('plan ended answer', () => {
  it('the default says the plan has ended (a toast), and never throws', () => {
    reset();
    assert.doesNotThrow(() => ext.reportPlanRequired({ error: 'plan_required', plan: 'none' }));
  });

  it('a product onPlanRequired receives the refusal exactly as the Worker sent it, and onLimit is not called for it', () => {
    const ended: unknown[] = [];
    const limits: unknown[] = [];
    start({ onPlanRequired: (r) => void ended.push(r), onLimit: (r) => void limits.push(r) });
    ext.reportPlanRequired({ error: 'plan_required', plan: 'none' });
    assert.deepEqual(ended, [{ error: 'plan_required', plan: 'none' }]);
    assert.deepEqual(limits, []);
    reset();
  });

  it('a start without onPlanRequired puts the default back, and refuses one that is not a function', () => {
    const seen: unknown[] = [];
    start({ onPlanRequired: (r) => void seen.push(r) });
    reset();
    ext.reportPlanRequired({ error: 'plan_required', plan: 'none' });
    assert.deepEqual(seen, []);
    assert.throws(() => start({ onPlanRequired: 'nope' as unknown as () => void }), /onPlanRequired must be a function/);
    reset();
  });
});

describe('the product banner', () => {
  it('a product with no banner has none: the shell draws nothing above its screens', () => {
    reset();
    assert.equal(ext.extraBanner(), null);
  });

  it('keeps the banner it is given, and a later start without one drops it', () => {
    start({ banner: load });
    assert.equal(ext.extraBanner(), load);
    reset();
    assert.equal(ext.extraBanner(), null);
  });

  it('refuses a banner that has no load function', () => {
    assert.throws(() => start({ banner: 'nope' as unknown as typeof load }), /banner needs a load function/);
    assert.equal(ext.extraBanner(), null);
    reset();
  });
});
