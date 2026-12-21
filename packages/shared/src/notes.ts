/** Household notes: shared with everyone. Body is plain text with a little markdown (see screens/notes/body.ts). */

/** Soft swatch for a note card; null is the plain card. */
export type NoteColor = 'sun' | 'mint' | 'sky' | 'rose' | 'lilac';

export interface Note {
  id: string;
  title: string;
  body: string;
  color: NoteColor | null;
  pinned: boolean;
  created_by: string | null;
  /** member id of the last editor (null for a frame); the editor's name comes from the household */
  updated_by: string | null;
  created_at: number;
  /** epoch ms of the last edit */
  updated_at: number;
}

/** GET /api/notes: unarchived notes, pinned first, then the most recently edited. */
export interface NotesResponse {
  notes: Note[];
}

/** POST /api/notes, GET /api/notes/:id, PATCH /api/notes/:id */
export interface NoteResponse {
  note: Note;
}

/** POST /api/notes (every field optional) */
export interface CreateNoteRequest {
  title?: string;
  body?: string;
  color?: NoteColor | null;
  pinned?: boolean;
}

/** PATCH /api/notes/:id: any subset of the fields */
export type UpdateNoteRequest = CreateNoteRequest;
