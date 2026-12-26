export const view_modes = {
  FULL: 1,
  SLIM: 2,
  GRID: 3,
  RESULT: 4,
  TILE: 5,
}

// Views that select notes with circles for multi-select (#155)
export const compact_view_modes = [view_modes.SLIM, view_modes.GRID, view_modes.TILE]

// No selection: No specific note is selected
// Not selected: This specific note is not the one selected (and there is one selected)
// Selected: This note is selected. Tabbing should be limited to this note.
// Edit: This note is being edited.
// Edit Ideas: This note is in the mode of editing ideas
// Edit Piles: Ditto piles
export const note_modes = {
  NO_SELECTION: 'No selection',
  NOT_SELECTED: 'Not selected',
  SELECTED: 'Selected',
  EDIT: 'Editing',
  EDIT_IDEAS: 'Editing Ideas',
  EDIT_PILES: 'Editing Piles',
  EDIT_LINKS: 'Editing Links',
}

export const modifiers = {
  auth: 'auth',
  find: 'find',
  help: 'help',
  home: 'home',
  idea: 'idea',
  list: 'list',
  note: 'note',
  pile: 'pile',
  work: 'work',
  flip: 'flip',
  file: 'file',
  slim: 'slim',
  grid: 'grid',
  full: 'full',
  tile: 'tile',
  load: 'load',
  read: 'read',
  maintenance: 'maintenance',
  time: 'time',
  scan: 'scan',
}

export const keyCodes = {
  delete: 8,
  new: 78, // n
  esc: 27, // escape
  format: 70, // f
  suggest: 83, // s
  accept: 65, // a
  edit: 69, // e
  ideas: 84, // t (tags)
  piles: 80, // p
  enter: 13, //enter
  open: 79, // o
  full: 49, // 1
  slim: 50, // 2
  grid: 51, // 3
  tile: 52, // 4
  ocr: 82, // r (changed from c to avoid conflict with copy)
  image: 73, // i
  link: 76, // l
  nextImage: 75, //k
  prevImage: 74, //j
  help: 191, // / (forward slash) - Ctrl+/ for help
  // Flip review ratings: 1/2/3 with no modifier
  reviewFast: 49, // 1
  reviewMed: 50, // 2
  reviewSlow: 51, // 3
  // Note list navigation: j/k/o with no modifier (e reuses `edit`)
  listNext: 74, // j
  listPrev: 75, // k
  listOpen: 79, // o
  // Global single keys: home, create a note
  home: 72, // h
  create: 67, // c
  dryRun: 68, // d, with Shift: maintenance dry run
  quickSearch: 75, // k (Cmd/Ctrl+K, registry search.quick)
  // On a selected note: copy nick, show more, zoom (delete is Shift+3, #)
  copyNick: 89, // y
  more: 77, // m (Ctrl+M in edit mode: fewer/more fields)
  zoom: 90, // z
  deleteKey: 51, // 3, with Shift: #
  upload: 85, // u (Ctrl+U in edit mode)
  // Entity pages (single keys, not while editing)
  viewNotes: 86, // v
  narrow: 70, // f (filter)
  read: 82, // r
  importNotes: 73, // i
  back: 66, // b
  // Selecting notes in slim/grid/tile views
  toggleSelect: 88, // x
  selectAll: 56, // 8, with Shift: *
  addWork: 87, // w
  addAuthor: 50, // 2, with Shift: @
  // List paging
  prevPage: 219, // [
  nextPage: 221, // ]
  // Image navigation on a selected note: arrow keys with no modifier
  arrowLeft: 37,
  arrowRight: 39,
  // Flip navigation: n/p with no modifier
  flipNext: 78, // n
  flipPrev: 80, // p
}

// Keyboard scopes - ordered from most specific to least specific
export const keyboardScopes = {
  NOTE_EDIT: 'note_edit',
  NOTE_EDIT_IDEAS: 'note_edit_ideas',
  NOTE_EDIT_PILES: 'note_edit_piles',
  NOTE_EDIT_LINKS: 'note_edit_links',
  NOTE_SELECTED: 'note_selected',
  NOTE_LIST: 'note_list',
  FLIP: 'flip',
  AUTOCOMPLETE: 'autocomplete',
  SEARCH_BAR: 'search_bar',
  ENTITY_EDIT: 'entity_edit',
  ENTITY_PAGE: 'entity_page',
  GLOBAL: 'global',
}

// Notes per page on entity pages (author, idea, pile, work). Matches the
// server's per-request cap, so entities under it still show on one page.
export const ENTITY_NOTES_PAGE_SIZE = 500
