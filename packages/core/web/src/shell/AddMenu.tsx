import { useState } from 'preact/hooks';
import type { HouseholdResponse, ListsResponse } from '@fd/shared';
import { Button, Icon, Sheet, toast } from '@fd/ui';
import { peek, useQuery } from '../data.ts';
import { useIsFrame, useLayout } from '../layout.ts';
import { newNote } from '../screens/notes/create.ts';
import { current, navigate } from '../router.ts';
import { openSheet, preloadSheet, type SheetName } from '../sheets.ts';
import { addMenuOpen, closeAddMenu } from './addMenuState.ts';
import styles from './shell.module.css';

interface Tile {
  id: string;
  icon: string;
  bg: string;
  title: string;
  hint: string;
}
const TILES: Tile[] = [
  { id: 'event', icon: 'calendar', bg: '#E4EEFB', title: 'Event', hint: 'To the family calendar' },
  { id: 'chore', icon: 'square-check-big', bg: '#E1F3EA', title: 'Chore or routine', hint: 'For someone, or anyone' },
  { id: 'item', icon: 'shopping-cart', bg: '#FBF0D9', title: 'List item', hint: 'Groceries or any list' },
  { id: 'meal', icon: 'utensils', bg: '#FAE5EE', title: 'Plan a meal', hint: 'Recipe, note, leftovers or eat out' },
  { id: 'recipe', icon: 'book-open', bg: '#EDE9FC', title: 'Recipe', hint: 'Link, caption, photo, typed' },
  { id: 'photos', icon: 'camera', bg: '#E1F3EA', title: 'Photos', hint: 'Upload to an album' },
  { id: 'note', icon: 'sticky-note', bg: '#FBF0D9', title: 'Note', hint: 'Shared with the family' },
  { id: 'drawing', icon: 'brush', bg: '#FBE7E5', title: 'Drawing', hint: 'Draw, then save it' },
];

/** The tile that belongs to each screen (route `nav`); it is listed first so the + does the obvious thing from there. */
const TILE_FOR_NAV: Record<string, string> = { calendar: 'event', chores: 'chore', lists: 'item', meals: 'meal', recipes: 'recipe', photos: 'photos', notes: 'note', draw: 'drawing' };

/** Tiles in display order: the current screen's first. */
function orderedTiles(): Tile[] {
  const first = TILE_FOR_NAV[current.value.route?.nav ?? ''];
  // on a to-do list (or Starred) the list tile is a task: stars, a description, a due date
  const tiles = onTodoList() ? TILES.map((t) => (t.id === 'item' ? { ...t, icon: 'square-check-big', title: 'Task', hint: 'To this to-do list' } : t)) : TILES;
  return first ? [...tiles.filter((t) => t.id === first), ...tiles.filter((t) => t.id !== first)] : tiles;
}

/** The open screen is a to-do list or Starred, so the + adds a task (the Add task sheet) rather than a quick shopping item. */
function onTodoList(): boolean {
  const m = current.value;
  if (m.route?.pattern !== '/lists/:id') return false;
  if (m.params.id === 'starred') return true;
  return peek<ListsResponse>('/api/lists')?.lists.find((l) => l.id === m.params.id)?.kind === 'todo';
}

const SHEET_FOR_TILE: Record<string, SheetName> = { event: 'add-event', chore: 'add-chore', item: 'add-list-item', meal: 'add-meal', recipe: 'add-recipe', photos: 'upload-photos' };
const preloadTile = (id: string) => {
  const name = id === 'item' && onTodoList() ? 'add-task' : SHEET_FOR_TILE[id];
  if (name) preloadSheet(name);
};

/** Where the user is, as pre-fill for the Add sheets: the day on screen (?date=), the open list, the open album. */
function context() {
  const m = current.value;
  // Meals shows one meal at a time on a phone (?day=): + plans around that day
  const date = m.query.get('date') ?? (m.route?.nav === 'meals' ? m.query.get('day') : null) ?? undefined;
  const listId = m.route?.pattern === '/lists/:id' ? m.params.id : undefined;
  const album = m.route?.pattern === '/photos/:album' ? m.params.album : undefined;
  return { date, listId, album };
}

/** The global Add menu (rail Add button / tab bar centre button). Mount once in App; open with openAddMenu(). */
export function AddMenu() {
  if (!addMenuOpen.value) return null;
  return <AddMenuSheet />;
}

function AddMenuSheet() {
  const frame = useIsFrame();
  const phone = useLayout() === 'phone';
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const [qr, setQr] = useState(false);

  const pick = (id: string) => {
    const ctx = context();
    const open = (name: SheetName, props: Record<string, unknown> = {}) => {
      closeAddMenu();
      openSheet(name, props);
    };
    // Only pass the context keys that exist, so sheets can tell "no context" from a value.
    const pre = (...keys: Array<'date' | 'listId' | 'album'>) =>
      Object.fromEntries(keys.filter((k) => ctx[k] !== undefined).map((k) => [k, ctx[k]]));
    switch (id) {
      case 'event':
        return open('add-event', pre('date'));
      case 'chore':
        return open('add-chore', pre('date'));
      case 'meal':
        return open('add-meal', pre('date'));
      case 'recipe':
        return open('add-recipe');
      case 'photos':
        if (frame) return setQr(true);
        return open('upload-photos', pre('album'));
      case 'item': {
        if (onTodoList()) return open('add-task', ctx.listId && ctx.listId !== 'starred' ? { listId: ctx.listId } : { starred: true });
        const list = ctx.listId ?? household.data.value?.groceryList ?? 'groceries';
        // phone: a sheet over wherever you are, which stays open for several items; wide: the list's own add field
        if (phone) return open('add-list-item', { listId: list });
        closeAddMenu();
        return navigate(`/lists/${encodeURIComponent(list)}?add=1`);
      }
      case 'note':
        closeAddMenu();
        return void newNote().then(
          (id) => navigate(`/notes/${encodeURIComponent(id)}`),
          () => toast("Couldn’t start a note. Try again.", { kind: 'error' }),
        );
      case 'drawing':
        closeAddMenu();
        return navigate('/draw');
    }
  };

  if (qr) {
    const url = `/api/qr?text=${encodeURIComponent(location.origin + '/photos')}`;
    return (
      <Sheet title="Add photos" onClose={closeAddMenu} footer={<Button variant="ghost" onClick={() => setQr(false)}>Back</Button>}>
        <div class={styles.qr}>
          <img src={url} width="220" height="220" alt="QR code that opens Photos on your phone" />
          <p>Scan with your phone to add photos. They show up here once uploaded.</p>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title="Add" variant="popover" onClose={closeAddMenu}>
      <div class={styles.tiles}>
        {orderedTiles().map((t) => (
          <button key={t.id} type="button" class={styles.tile} onPointerDown={() => preloadTile(t.id)} onClick={() => pick(t.id)}>
            <span class={styles.ic} style={{ background: t.bg }}>
              <Icon name={t.icon} />
            </span>
            <span>
              <b>{t.title}</b>
              <small>{t.id === 'photos' && frame ? 'Scan a QR code with your phone' : t.hint}</small>
            </span>
          </button>
        ))}
      </div>
      <div class={styles.ctx}>Opens pre-filled from where you are: on Calendar it uses the day on screen, on Lists the open list.</div>
    </Sheet>
  );
}
