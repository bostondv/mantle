import { describe, expect, it } from 'vitest';
import type { NoteResponse, NotesResponse, OkResponse } from '@fd/shared';
import { linkify, parseBody, toggleCheck } from '../../web/src/screens/notes/body.ts';
import { anonRequest, signedInRequest } from './helpers.ts';

describe('notes', () => {
  it('creates a note, reads it back, and lists it', async () => {
    const as = await signedInRequest();
    const created = await as.json<NoteResponse>(await as.post('/api/notes', { title: 'Groceries', body: 'Milk', color: 'mint', pinned: true }));
    expect(created.note).toMatchObject({ title: 'Groceries', body: 'Milk', color: 'mint', pinned: true, created_by: 'morgan', updated_by: 'morgan' });

    const one = await as.json<NoteResponse>(await as.get(`/api/notes/${created.note.id}`));
    expect(one.note.id).toBe(created.note.id);

    const list = await as.json<NotesResponse>(await as.get('/api/notes'));
    expect(list.notes.map((n) => n.id)).toContain(created.note.id);
  });

  it('a blank note is allowed (the editor starts from one)', async () => {
    const as = await signedInRequest();
    const res = await as.post('/api/notes', {});
    expect(res.status).toBe(201);
    expect((await as.json<NoteResponse>(res)).note).toMatchObject({ title: '', body: '', color: null, pinned: false });
  });

  it('refuses bad fields: unknown colour, wrong types, a title that is too long', async () => {
    const as = await signedInRequest();
    expect((await as.post('/api/notes', { color: 'neon' })).status).toBe(400);
    expect((await as.post('/api/notes', { pinned: 'yes' })).status).toBe(400);
    expect((await as.post('/api/notes', { title: 'x'.repeat(201) })).status).toBe(400);
    const made = await as.json<NoteResponse>(await as.post('/api/notes', { title: 'ok' }));
    expect((await as.patch(`/api/notes/${made.note.id}`, { color: 'neon' })).status).toBe(400);
  });

  it('PATCH changes only the fields sent, and records who edited and when', async () => {
    const as = await signedInRequest();
    const { note } = await as.json<NoteResponse>(await as.post('/api/notes', { title: 'Plan', body: 'one' }));
    const res = await as.patch(`/api/notes/${note.id}`, { body: 'one\ntwo', pinned: true, color: 'sky' });
    expect(res.status).toBe(200);
    const body = await as.json<NoteResponse>(res);
    expect(body.note).toMatchObject({ title: 'Plan', body: 'one\ntwo', pinned: true, color: 'sky', updated_by: 'morgan' });

    // null clears the colour
    const cleared = await as.json<NoteResponse>(await as.patch(`/api/notes/${note.id}`, { color: null }));
    expect(cleared.note.color).toBeNull();
    expect(cleared.note.body).toBe('one\ntwo');
  });

  it('pinned notes come first in the list', async () => {
    const as = await signedInRequest();
    const plain = await as.json<NoteResponse>(await as.post('/api/notes', { title: 'Plain order test' }));
    const pinned = await as.json<NoteResponse>(await as.post('/api/notes', { title: 'Pinned order test', pinned: true }));
    const list = await as.json<NotesResponse>(await as.get('/api/notes'));
    const ids = list.notes.map((n) => n.id);
    expect(ids.indexOf(pinned.note.id)).toBeLessThan(ids.indexOf(plain.note.id));
    expect(list.notes.find((n) => n.id === pinned.note.id)?.pinned).toBe(true);
  });

  it('a checkbox ticked in the UI persists as a rewritten body line', async () => {
    const as = await signedInRequest();
    const body = 'Shopping\n[ ] milk\n- eggs\n[x] bread';
    const { note } = await as.json<NoteResponse>(await as.post('/api/notes', { title: 'Checks', body }));

    const ticked = toggleCheck(note.body, 1);
    expect(ticked).toBe('Shopping\n[x] milk\n- eggs\n[x] bread');
    await as.patch(`/api/notes/${note.id}`, { body: ticked });
    expect((await as.json<NoteResponse>(await as.get(`/api/notes/${note.id}`))).note.body).toBe(ticked);

    // and back again, on the ticked line
    const unticked = toggleCheck(ticked, 3);
    expect(unticked).toBe('Shopping\n[x] milk\n- eggs\n[ ] bread');
  });

  it('archive (DELETE) hides the note from the list and from GET, and it cannot be edited any more', async () => {
    const as = await signedInRequest();
    const { note } = await as.json<NoteResponse>(await as.post('/api/notes', { title: 'To archive' }));
    const res = await as.del(`/api/notes/${note.id}`);
    expect(await as.json<OkResponse>(res)).toEqual({ ok: true });

    const list = await as.json<NotesResponse>(await as.get('/api/notes'));
    expect(list.notes.map((n) => n.id)).not.toContain(note.id);
    expect((await as.get(`/api/notes/${note.id}`)).status).toBe(404);
    expect((await as.patch(`/api/notes/${note.id}`, { title: 'x' })).status).toBe(404);
    expect((await as.del(`/api/notes/${note.id}`)).status).toBe(404);
  });

  it('unknown ids are 404', async () => {
    const as = await signedInRequest();
    expect((await as.get('/api/notes/nope')).status).toBe(404);
    expect((await as.patch('/api/notes/nope', { title: 'x' })).status).toBe(404);
  });

  it('GET carries an ETag, and an unchanged list answers 304', async () => {
    const as = await signedInRequest();
    await as.post('/api/notes', { title: 'Etag note' });
    const first = await as.get('/api/notes');
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    const again = await as.get('/api/notes', { headers: { 'if-none-match': etag! } });
    expect(again.status).toBe(304);

    const { note } = await as.json<NoteResponse>(await as.post('/api/notes', { title: 'Changes the list' }));
    const changed = await as.get('/api/notes', { headers: { 'if-none-match': etag! } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
    expect((await as.json<NotesResponse>(changed)).notes.map((n) => n.id)).toContain(note.id);

    const one = await as.get(`/api/notes/${note.id}`);
    expect(one.headers.get('etag')).toBeTruthy();
  });

  it('is behind the gate', async () => {
    expect((await anonRequest('/api/notes')).status).toBe(401);
  });
});

describe('note body helpers', () => {
  it('parses text, gaps, bullets and checkboxes', () => {
    expect(parseBody('Hi\n\n- one\n[ ] two\n[X] three')).toEqual([
      { kind: 'text', text: 'Hi' },
      { kind: 'blank' },
      { kind: 'bullet', text: 'one' },
      { kind: 'check', checked: false, text: 'two' },
      { kind: 'check', checked: true, text: 'three' },
    ]);
  });

  it('toggles only a checkbox line, and leaves the rest of the body alone', () => {
    expect(toggleCheck('a\n[ ] b', 0)).toBe('a\n[ ] b');
    expect(toggleCheck('a\n[ ] b', 5)).toBe('a\n[ ] b');
    expect(toggleCheck('  [ ] indented', 0)).toBe('  [x] indented');
  });

  it('links http and https addresses and keeps trailing punctuation out of the link', () => {
    expect(linkify('see https://example.com/a, then')).toEqual([
      { text: 'see ' },
      { text: 'https://example.com/a', href: 'https://example.com/a' },
      { text: ', then' },
    ]);
    expect(linkify('no links here')).toEqual([{ text: 'no links here' }]);
  });
});
