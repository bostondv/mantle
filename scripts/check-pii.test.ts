/**
 * Unit tests for scripts/check-pii.ts, on in-memory fixtures. Personal terms here are invented stand-ins, never real names.
 *   tsx --test scripts/check-pii.test.ts
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Entry, type Finding, parseTerms, scanEntries } from './check-pii.ts';

const file = (name: string, text: string): Entry => ({ file: name, bytes: new TextEncoder().encode(text) });
const scan = (entries: Entry[], terms: string[] = []): Finding[] => scanEntries(entries, { terms });
const rules = (findings: Finding[]): string[] => findings.map((f) => `${f.file}:${f.line ?? '-'} ${f.rule}`);

describe('email domains', () => {
  it('passes fictional domains and Google group calendar IDs', () => {
    const text = 'morgan@example.com jamie@example.org nora@example.net kid@sub.example.net t@family.test family@group.calendar.google.com';
    assert.deepEqual(scan([file('a.ts', text)]), []);
  });

  it('flags a real mailbox with its file and line', () => {
    const findings = scan([file('notes.md', 'first line\nwrite to pat@gmail.com')]);
    assert.deepEqual(findings, [{ file: 'notes.md', line: 2, rule: 'email-domain', detail: 'pat@gmail.com' }]);
  });

  it('flags a reserved TLD that is not on the fictional list', () => {
    assert.deepEqual(rules(scan([file('a.md', 'morgan@family.example')])), ['a.md:1 email-domain']);
  });

  it('does not read URL userinfo as a mailbox', () => {
    assert.deepEqual(scan([file('a.ts', "fetch('https://user:pw@www.youtube.com/watch')")]), []);
  });
});

describe('personal paths', () => {
  it('flags home directories and plan paths', () => {
    const text = '/Users/someone/Dev\n~/Plans/x.md';
    assert.deepEqual(rules(scan([file('a.md', text)])), ['a.md:1 personal-path', 'a.md:2 personal-path']);
  });

  it('does not read a lower-case users segment (a Google API path) as a home directory', () => {
    assert.deepEqual(scan([file('a.ts', 'fetch(`https://tasks.googleapis.com/tasks/v1/users/@me/lists`)')]), []);
  });

  it('lets a file keep only the tokens its allow entry names', () => {
    const allow = [{ file: 'notes.md', tokens: ['~/plans'] }];
    assert.deepEqual(scanEntries([file('notes.md', 'Plan: ~/Plans/x')], { terms: [], allow }), []);
    assert.deepEqual(rules(scanEntries([file('notes.md', 'cwd /Users/someone/x')], { terms: [], allow })), ['notes.md:1 personal-path']);
    assert.deepEqual(rules(scan([file('docs/x.md', '~/Plans/x')])), ['docs/x.md:1 personal-path']);
  });
});

describe('personal terms', () => {
  it('matches a name case-insensitively on word boundaries', () => {
    const findings = scan([file('a.ts', 'owner: mirela\nMirelas\nquill-harbor')], ['Mirela', 'Quill-Harbor']);
    assert.deepEqual(rules(findings), ['a.ts:1 personal-term', 'a.ts:3 personal-term']);
  });

  it('lets a term pass as a CSS font fallback, and nowhere else', () => {
    assert.deepEqual(scan([file('a.css', "font-family: 'Fraunces', Quill, serif;")], ['Quill']), []);
    assert.deepEqual(rules(scan([file('a.ts', "{ name: 'Quill', color: 'red' }")], ['Quill'])), ['a.ts:1 personal-term']);
  });

  it('matches a coordinate as a whole number', () => {
    const findings = scan([file('a.json', '"lat": 43.6532,\n"x": 143.6532')], ['43.6532']);
    assert.deepEqual(rules(findings), ['a.json:1 personal-term']);
  });

  it('never echoes the term it matched', () => {
    const [finding] = scan([file('a.ts', 'owner: mirela')], ['Mirela']);
    assert.equal(finding?.rule, 'personal-term');
    assert.ok(!JSON.stringify(finding).toLowerCase().includes('mirela'));
  });

  it('checks nothing when there are no terms', () => {
    assert.deepEqual(scan([file('a.ts', 'owner: mirela')]), []);
  });

});

describe('images', () => {
  const big = new Uint8Array(200 * 1024);

  it('flags a big image outside the image folders', () => {
    assert.deepEqual(rules(scan([{ file: 'docs/family.jpg', bytes: big }])), ['docs/family.jpg:- image']);
  });

  it('allows big images in the image folders, and small ones anywhere', () => {
    const entries: Entry[] = [
      { file: 'fixtures/photos/display/a.webp', bytes: big },
      { file: 'design/brand/b.png', bytes: big },
      { file: 'docs/icon.png', bytes: new Uint8Array(10 * 1024) },
    ];
    assert.deepEqual(scan(entries), []);
  });
});

describe('binary files', () => {
  it('applies the text rules to text only', () => {
    const blob = new Uint8Array([0, ...new TextEncoder().encode('pat@gmail.com /Users/someone mirela')]);
    assert.deepEqual(scan([{ file: 'data.bin', bytes: blob }], ['Mirela']), []);
  });
});

describe('parseTerms', () => {
  it('reads PII_TERMS and the .pii.local text, skipping blanks and # comments', () => {
    const terms = parseTerms(' Mirela, Quill-Harbor ', '# real values, never committed\n\n43.6532\n');
    assert.deepEqual(terms, ['Mirela', 'Quill-Harbor', '43.6532']);
  });

  it('has no terms without either source', () => {
    assert.deepEqual(parseTerms(undefined, ''), []);
  });
});
