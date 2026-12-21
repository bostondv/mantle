import type { NoteResponse } from '@fd/shared';
import { api } from '../../api.ts';
import { refresh } from '../../data.ts';

/** Starts a blank shared note and returns its id. The editor archives it again if it is left empty. */
export async function newNote(): Promise<string> {
  const { note } = await api.post<NoteResponse>('/api/notes', {});
  void refresh('/api/notes');
  return note.id;
}
