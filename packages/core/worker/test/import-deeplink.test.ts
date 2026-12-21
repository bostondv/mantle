import { describe, expect, it } from 'vitest';
import { sharedCaption, sharedId, sharedLink, sharedText } from '../../web/src/screens/recipes/form/shared.ts';

const q = (s: string) => new URLSearchParams(s);

describe('import deep link: /recipes/import?url=&text=&title=&inbox=', () => {
  it('finds the link in url, then text, then title', () => {
    expect(sharedLink(q('url=https%3A%2F%2Fa.test%2Fr'))).toBe('https://a.test/r');
    expect(sharedLink(q('text=Look%20at%20this%20https%3A%2F%2Fb.test%2Fx.'))).toBe('https://b.test/x');
    expect(sharedLink(q('title=https%3A%2F%2Fc.test%2F'))).toBe('https://c.test/');
    expect(sharedLink(q('text=no%20link%20here'))).toBeNull();
  });

  it('keeps the shared text as a caption only when it is long enough, without links', () => {
    const long = 'Crispy smashed potatoes: boil, smash, roast at 450 until golden. https://t.test/v';
    expect(sharedCaption(q(`text=${encodeURIComponent(long)}`))).toBe('Crispy smashed potatoes: boil, smash, roast at 450 until golden.');
    expect(sharedCaption(q('text=short'))).toBeUndefined();
  });

  it('joins title and text when there is no link', () => {
    expect(sharedText(q('title=Soup&text=1%20cup%20lentils'))).toBe('Soup\n1 cup lentils');
    expect(sharedText(q(''))).toBe('');
  });

  it('only accepts a 32-character hex id for inbox or shared', () => {
    const id = 'a'.repeat(32);
    expect(sharedId(q(`inbox=${id}`))).toBe(id);
    expect(sharedId(q(`shared=${id}`))).toBe(id);
    expect(sharedId(q('inbox=../etc'))).toBeNull();
    expect(sharedId(q(''))).toBeNull();
  });
});
