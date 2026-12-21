import { describe, expect, it } from 'vitest';
import { safeNext, signinPath, withNext } from '../src/auth/next.ts';

describe('safeNext', () => {
  it.each([
    ['/', '/'],
    ['/recipes/add?url=https%3A%2F%2Fexample.com%2Fx', '/recipes/add?url=https%3A%2F%2Fexample.com%2Fx'],
    ['/calendar/week#day', '/calendar/week#day'],
    ['/%2F%2Fevil.com', '/%2F%2Fevil.com'], // a path, not a host: the origin check keeps it on this site
    ['/pair/approve?code=123456', '/pair/approve?code=123456'], // the phone's approve screen is fine
  ])('keeps the same-origin path %s', (value, out) => {
    expect(safeNext(value)).toBe(out);
  });

  it.each([
    ['//evil.com'],
    ['///evil.com'],
    ['/\\evil.com'],
    ['\\\\evil.com'],
    ['/\\/evil.com'],
    ['https://evil.com'],
    ['http://evil.com/x'],
    ['HTTPS://evil.com'],
    ['javascript:alert(1)'],
    ['JaVaScRiPt:alert(1)'],
    ['data:text/html,hi'],
    ['evil.com/x'],
    ['recipes/add'],
    ['/\n/evil.com'],
    ['/\t/evil.com'],
    ['/%0A/evil.com'],
    ['/%0d%0aSet-Cookie:x=1'],
    ['/%00'],
    ['/%7f'],
    ['/a\u0000b'],
    ['/a\u007fb'],
    [''],
    [' /recipes'],
    ['/' + 'a'.repeat(2048)],
    [undefined],
    [null],
  ])('falls back to "/" for %j', (value) => {
    expect(safeNext(value as string)).toBe('/');
  });

  it.each([
    ['/signin'],
    ['/signup'],
    ['/signin/device'],
    ['/SignIn/link?t=abc'],
    ['/signin/email?x=1'],
    ['/pair'],
    ['/pair/'],
    ['/./signin'],
    ['/%2e/signin'],
    ['/api'],
    ['/api/devices'],
    ['/API/devices'],
    ['/api/auth/pair/claim'],
  ])('never points at the sign-in, unpaired pair or API paths: %s', (value) => {
    expect(safeNext(value)).toBe('/');
  });

  it('accepts a path that only mentions these names', () => {
    expect(safeNext('/apiary')).toBe('/apiary');
    expect(safeNext('/recipes/signin-tips')).toBe('/recipes/signin-tips');
  });
});

describe('withNext and signinPath', () => {
  it('leaves next off for the home page and encodes the target otherwise', () => {
    expect(withNext('/signin', '/')).toBe('/signin');
    expect(withNext('/signin', '/recipes/add?url=https://x.example/a')).toBe('/signin?next=%2Frecipes%2Fadd%3Furl%3Dhttps%3A%2F%2Fx.example%2Fa');
    expect(withNext('/signin', '//evil.com')).toBe('/signin');
  });

  it('adds the error code next to next', () => {
    expect(signinPath('/', 'google')).toBe('/signin?error=google');
    expect(signinPath('/calendar', 'google')).toBe('/signin?next=%2Fcalendar&error=google');
    expect(signinPath('/x', undefined)).toBe('/signin?next=%2Fx');
    expect(signinPath(undefined)).toBe('/signin');
  });
});
