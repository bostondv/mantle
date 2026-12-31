import type { Feature, Step, Target } from 'featuremap';

const SRC = ['packages/core/web/src/screens/photos/**', 'packages/core/worker/src/routes/photos.ts', 'e2e/features/photos.ts', 'e2e/actions/photos.ts'];
const phone = ['phone'];
const wide = ['tablet'];
const sheet: Target = { role: 'dialog', name: 'Add photos', exact: true };
/** The Add photos sheet: the tab bar's + and its Photos tile on a phone, the screen's own button on wide screens. */
const openUpload: Step[] = [
  { tap: { role: 'button', name: 'Add', exact: true }, layouts: phone },
  { tap: { role: 'button', name: '/^Photos/' }, layouts: phone },
  { tap: { role: 'button', name: 'Add photos', exact: true }, layouts: wide },
  { wait: sheet },
];
const photoFile: Step = { upload: { target: { css: 'input[type=file]', in: sheet }, files: ['{photo}'] } };
const removeAlbumNamed = (name: string): Step => ({ do: { name: 'photos.removeAlbums', args: { name } } });
/** Turns the viewer one photo: its Next or Previous button on wide screens; the phone hides the buttons, so a swipe turns the page there. */
const turn = (dir: 'next' | 'prev'): Step[] => [
  { tap: { role: 'button', name: dir === 'next' ? 'Next photo' : 'Previous photo', exact: true }, layouts: wide },
  { do: { name: 'photos.swipe', args: { dir } }, layouts: phone },
];

export const photos: Feature[] = [
  {
    id: 'photos',
    title: 'Photos',
    description: 'One tile per album with its cover, name and photo count. Open an album, make a new one, add photos, or start the slideshow (phone: top-bar icons; wide: a toolbar).',
    routes: ['/photos'],
    owns: SRC,
    reach: [{ goto: '/photos' }],
    states: { default: { about: 'the four seeded albums' } },
    checks: [
      { visible: { role: 'heading', name: 'Photos' } },
      { count: { role: 'link', name: '/^(School year|Family days|Summer at the lake|Beach trip 2021)/', min: 4 } },
      { visible: { role: 'link', name: 'School year 4 photos' } },
      { visible: { role: 'link', name: 'Slideshow' } },
      { visible: { role: 'button', name: 'New album' } },
    ],
    flows: [
      {
        name: 'a tile opens its album',
        layouts: phone,
        ops: [
          { goto: '/photos' },
          { tap: { role: 'link', name: 'School year' } },
          { url: '/photos/alb-school' },
          { visible: { role: 'button', name: 'Grade 4 and grade 1', exact: true } },
          { count: { role: 'button', name: '/Grade 4 and grade 1|Maple Lions|volcano|first recital/', n: 4 } },
        ],
      },
      {
        name: 'the slideshow link opens the screensaver',
        layouts: phone,
        ops: [{ goto: '/photos' }, { tap: { role: 'link', name: 'Slideshow' } }, { url: '/screensaver' }],
      },
    ],
  },
  {
    id: 'photos.new-album',
    title: 'New album',
    description: 'A small sheet: name the album, Create album (disabled while the name is empty) or Cancel. The new album shows in the grid with no cover.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/photos' }, { tap: { role: 'button', name: 'New album' } }],
    states: { default: {} },
    checks: [
      { visible: { role: 'dialog', name: 'New album', exact: true } },
      { visible: { label: 'Album name', exact: true } },
      { attr: { target: { role: 'button', name: 'Create album', exact: true }, name: 'disabled', matches: '.*' } },
    ],
    flows: [
      {
        name: 'creates an album and shows it in the grid',
        layouts: phone,
        ops: [
          { goto: '/photos' },
          { tap: { role: 'button', name: 'New album' } },
          { fill: { label: 'Album name', exact: true, value: 'Fall {tag}' }, undo: [removeAlbumNamed('Fall {tag}')] },
          { tap: { role: 'button', name: 'Create album', exact: true } },
          { notVisible: { role: 'dialog', name: 'New album', exact: true } },
          { visible: { role: 'link', name: 'Fall {tag}' } },
          { visible: { text: 'Created Fall {tag}' } },
          { api: { path: '/api/photos/albums', pick: 'albums', where: { name: 'Fall {tag}' }, count: 1 } },
        ],
      },
      {
        name: 'Cancel closes the sheet and makes nothing',
        layouts: phone,
        ops: [
          { goto: '/photos' },
          { tap: { role: 'button', name: 'New album' } },
          { fill: { label: 'Album name', exact: true, value: 'Nope {tag}' } },
          { tap: { role: 'button', name: 'Cancel', exact: true } },
          { notVisible: { role: 'dialog', name: 'New album', exact: true } },
          { notVisible: { role: 'link', name: 'Nope {tag}' } },
          { api: { path: '/api/photos/albums', pick: 'albums', where: { name: 'Nope {tag}' }, count: 0 } },
        ],
      },
    ],
  },
  {
    id: 'photos.upload',
    title: 'Add photos',
    description: 'The upload sheet: choose photos (the camera or the library), pick an album or make a new one, upload one at a time; each tile ends as added, skipped (already in the album) or failed. A frame shows a QR code instead.',
    routes: [],
    sheets: ['upload-photos'],
    owns: SRC,
    reach: [{ goto: '/photos' }, ...openUpload],
    states: { default: {} },
    checks: [
      { visible: { text: 'No photos yet', in: sheet } },
      { visible: { label: 'Album name', exact: true } },
      { visible: { role: 'button', name: 'New album', in: sheet } },
      { attr: { target: { role: 'button', name: 'Upload', exact: true, in: sheet }, name: 'disabled', matches: '.*' } },
    ],
    flows: [
      {
        name: 'uploads photos to a new album; a repeat upload of the same photo is skipped',
        layouts: phone,
        ops: [
          { goto: '/photos' },
          ...openUpload,
          photoFile,
          { visible: { text: '1 selected', in: sheet } },
          { fill: { label: 'Album name', exact: true, in: sheet, value: 'Trip {tag}' }, undo: [removeAlbumNamed('Trip {tag}')] },
          { tap: { role: 'button', name: 'Upload 1 photo', exact: true, in: sheet } },
          // the sheet counts what it has stored (its "Done" button shows before the upload ends, so wait for the count)
          { visible: { text: '1 added', exact: true, in: sheet } },
          { tap: { role: 'button', name: 'Done', exact: true, in: sheet } },
          { notVisible: sheet },
          // the album has it
          { goto: '/photos' },
          { tap: { role: 'link', name: 'Trip {tag}' } },
          { visible: { role: 'button', name: 'Photo 1 of 1', exact: true } },
          // the same photo again, into the album: skipped, nothing stored twice
          { goto: '/photos' },
          ...openUpload,
          photoFile,
          { tap: { role: 'button', name: 'Trip {tag}', in: sheet } },
          { tap: { role: 'button', name: 'Upload 1 photo', exact: true, in: sheet } },
          { visible: { text: 'Skipped (already in album)', in: sheet } },
          { visible: { text: '0 added, 1 skipped', exact: true, in: sheet } },
          { tap: { role: 'button', name: 'Done', exact: true, in: sheet } },
          // still one photo in the album
          { tap: { role: 'link', name: 'Trip {tag}' } },
          { visible: { role: 'button', name: 'Photo 1 of 1', exact: true } },
          { count: { role: 'button', name: '/^Photo 2 of/', n: 0 } },
        ],
      },
      {
        name: 'choosing an album hides the new-album name; Upload needs a photo',
        layouts: phone,
        ops: [
          { goto: '/photos' },
          ...openUpload,
          { visible: { label: 'Album name', exact: true } },
          { tap: { role: 'button', name: 'School year', in: sheet } },
          { attr: { target: { role: 'button', name: 'School year', in: sheet }, name: 'aria-pressed', equals: 'true' } },
          { notVisible: { label: 'Album name', exact: true } },
          { attr: { target: { role: 'button', name: 'Upload', exact: true, in: sheet }, name: 'disabled', matches: '.*' } },
          photoFile,
          { visible: { role: 'button', name: 'Upload 1 photo', exact: true, in: sheet } },
          { tap: { role: 'button', name: 'Cancel', exact: true, in: sheet } },
          { notVisible: sheet },
        ],
      },
    ],
  },
  {
    id: 'photos.album',
    title: 'Album',
    description: 'One album: a grid of thumbnails (60 at first, more as you scroll). Tap a photo to open the viewer. Phone: Rename and Delete are top-bar icons and Add photos is the + menu; wide screens have a toolbar. An empty album invites you to add photos.',
    routes: ['/photos/:album'],
    owns: SRC,
    reach: [{ goto: '/photos/alb-school' }],
    states: { default: { about: 'School year, four photos' } },
    checks: [
      { count: { role: 'button', name: '/Grade 4 and grade 1|Maple Lions|volcano|first recital/', n: 4 } },
      { visible: { role: 'button', name: 'Rename' } },
      { visible: { role: 'button', name: 'Delete album', exact: true } },
    ],
    flows: [
      {
        name: 'a new album is empty and offers Add photos',
        ops: [
          { api: { method: 'POST', path: '/api/photos/albums', body: { name: 'Empty {tag}' }, as: 'al' }, undo: [{ api: { method: 'DELETE', path: '/api/photos/albums/{al.album.id}' } }] },
          { goto: '/photos/{al.album.id}' },
          { visible: { text: 'No photos in this album' } },
          { visible: { role: 'button', name: 'Add photos', exact: true }, layouts: wide },
          { tap: { role: 'button', name: 'Add photos', exact: true, nth: 0 }, layouts: wide },
          { visible: sheet, layouts: wide },
        ],
      },
    ],
  },
  {
    id: 'photos.viewer',
    title: 'Photo viewer',
    description: 'A photo full screen with "N / M", Close, Delete, Previous and Next (also the arrow keys and Esc, and a swipe on touch); the caption and the date taken sit underneath.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/photos/alb-school' }, { tap: { role: 'button', name: 'Grade 4 and grade 1', exact: true } }],
    states: { default: {} },
    checks: [
      { visible: { role: 'dialog', name: 'School year, photo 1 of 4', exact: true } },
      { visible: { text: '1 / 4' } },
      { visible: { text: 'Grade 4 and grade 1', in: { role: 'dialog', name: 'School year, photo 1 of 4', exact: true } } },
      { visible: { role: 'button', name: 'Next photo', exact: true }, layouts: wide },
      { notVisible: { role: 'button', name: 'Previous photo', exact: true } },
    ],
    flows: [
      {
        name: 'Next and Previous turn the page; the ends have one button',
        ops: [
          { goto: '/photos/alb-school' },
          { tap: { role: 'button', name: 'Grade 4 and grade 1', exact: true } },
          ...turn('next'),
          { visible: { text: '2 / 4' } },
          { visible: { role: 'button', name: 'Previous photo', exact: true }, layouts: wide },
          ...turn('next'),
          ...turn('next'),
          { visible: { text: '4 / 4' } },
          // the last photo: no Next button, and a swipe past it stays on 4 / 4
          { notVisible: { role: 'button', name: 'Next photo', exact: true }, layouts: wide },
          { do: { name: 'photos.swipe', args: { dir: 'next' } }, layouts: phone },
          { visible: { text: '4 / 4' } },
          ...turn('prev'),
          { visible: { text: '3 / 4' } },
          { tap: { role: 'button', name: 'Close photo', exact: true } },
          { notVisible: { role: 'dialog', name: '/photo \\d of 4/' } },
        ],
      },
      {
        name: 'the arrow keys turn the page and Esc closes it',
        layouts: wide,
        ops: [
          { goto: '/photos/alb-school' },
          { tap: { role: 'button', name: 'Maple Lions', exact: true } },
          { visible: { text: '2 / 4' } },
          { press: 'ArrowRight' },
          { visible: { text: '3 / 4' } },
          { press: 'ArrowLeft' },
          { press: 'ArrowLeft' },
          { visible: { text: '1 / 4' } },
          { press: 'Escape' },
          { notVisible: { role: 'dialog', name: '/photo \\d of 4/' } },
        ],
      },
    ],
  },
  {
    id: 'photos.album-manage',
    title: 'Rename and delete an album or a photo',
    description: 'Rename album (a sheet with the name), Delete album (asks first and says how many photos go), and in the viewer Delete photo (asks first). Deleting is for everyone and cannot be undone.',
    routes: [],
    owns: SRC,
    reach: [
      { goto: '/photos' },
      { api: { method: 'POST', path: '/api/photos/albums', body: { name: 'Manage {tag}' }, as: 'al' }, undo: [{ api: { method: 'DELETE', path: '/api/photos/albums/{al.album.id}' } }] },
      { goto: '/photos/{al.album.id}' },
      { tap: { role: 'button', name: 'Delete album', exact: true } },
    ],
    states: { default: {} },
    checks: [
      { visible: { role: 'dialog', name: 'Delete Manage {tag}?', exact: true } },
      { visible: { text: 'This removes the album and its 0 photos for everyone' } },
    ],
    flows: [
      {
        name: 'renames an album',
        layouts: phone,
        ops: [
          { api: { method: 'POST', path: '/api/photos/albums', body: { name: 'Old {tag}' }, as: 'al' }, undo: [{ api: { method: 'DELETE', path: '/api/photos/albums/{al.album.id}' } }] },
          { goto: '/photos/{al.album.id}' },
          { tap: { role: 'button', name: 'Rename' } },
          { visible: { role: 'dialog', name: 'Rename album', exact: true } },
          { attr: { target: { role: 'button', name: 'Save', exact: true, in: { role: 'dialog', name: 'Rename album', exact: true } }, name: 'disabled', matches: '.*' } },
          { fill: { label: 'Album name', exact: true, value: 'New {tag}' } },
          { tap: { role: 'button', name: 'Save', exact: true } },
          { notVisible: { role: 'dialog', name: 'Rename album', exact: true } },
          { api: { path: '/api/photos/albums', pick: 'albums', where: { name: 'New {tag}' }, count: 1 } },
          { api: { path: '/api/photos/albums', pick: 'albums', where: { name: 'Old {tag}' }, count: 0 } },
          { goto: '/photos' },
          { visible: { role: 'link', name: 'New {tag}' } },
        ],
      },
      {
        name: 'Delete album asks first; Cancel keeps it, Delete album removes it and returns to Photos',
        layouts: phone,
        ops: [
          { api: { method: 'POST', path: '/api/photos/albums', body: { name: 'Doomed {tag}' }, as: 'al' }, undo: [{ api: { method: 'DELETE', path: '/api/photos/albums/{al.album.id}' } }] },
          { goto: '/photos/{al.album.id}' },
          { tap: { role: 'button', name: 'Delete album', exact: true } },
          { visible: { role: 'dialog', name: 'Delete Doomed {tag}?', exact: true } },
          { tap: { role: 'button', name: 'Cancel', exact: true } },
          { notVisible: { role: 'dialog', name: 'Delete Doomed {tag}?', exact: true } },
          { api: { path: '/api/photos/albums', pick: 'albums', where: { name: 'Doomed {tag}' }, count: 1 } },
          { tap: { role: 'button', name: 'Delete album', exact: true } },
          { tap: { role: 'button', name: 'Delete album', exact: true, in: { role: 'dialog' } } },
          { url: '/photos' },
          { notVisible: { role: 'link', name: 'Doomed {tag}' } },
          { api: { path: '/api/photos/albums', pick: 'albums', where: { name: 'Doomed {tag}' }, count: 0 } },
        ],
      },
    ],
  },
];
