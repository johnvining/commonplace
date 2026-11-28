# Website workflows — platform check-off

Every full workflow that works on the website, as an end-to-end
journey. Check each one off per platform when it works there the
same way. Fix differences in the shared components first (see the
`entity-pages` skill), not page by page.

## Notes

1. [ ] Browse the recent-notes home and open a note
   - [ ] iOS
   - [ ] Mac
   - [ ] iPad
2. [ ] Create a note (`c` / New Note), write, and save it
   - [ ] iOS
   - [ ] Mac
   - [ ] iPad
3. [ ] Edit a note in the edit form (title, text, take, links) and save
   - [ ] iOS
   - [ ] Mac
   - [ ] iPad
4. [ ] Add and remove an image on a note; OCR text lands in the note
   - [ ] iOS
   - [ ] Mac
   - [ ] iPad
5. [ ] Attach authors, people, a work, ideas, and piles to a note — and remove them
   - [ ] iOS
   - [ ] Mac
   - [ ] iPad
6. [ ] Delete a note (its links, images, nick, and stars go with it)
   - [ ] iOS
   - [ ] Mac
   - [ ] iPad

## Find and navigate

7. [ ] Quick bar (Ctrl+O): plain text searches, and Enter opens results
   - [ ] iOS
   - [ ] Mac
   - [ ] iPad
8. [ ] Quick bar keywords: `auth`, `idea`, `work`, `read`, `pile` suggest and open; an exact name opens directly; otherwise a category search
   - [ ] iOS
   - [ ] Mac
   - [ ] iPad
9. [ ] Quick bar `note` creates a note with the typed title, in edit mode
   - [ ] iOS
   - [ ] Mac
   - [ ] iPad
10. [ ] Quick bar nick (`n123456` etc.) opens its entity; a retired nick explains itself
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
11. [ ] Find page: text search across everything, scoped by category
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
12. [ ] Open a note or entity in its own page from any list; starred sidebar items open the item itself
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad

## Entities

13. [ ] Author page: works in citation form, notes, star/edit/delete; edited and translated groups
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
14. [ ] Work page: details, piles/ideas chips, notes, Read view
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
15. [ ] Idea page: overview, works, notes, add a note to the idea
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
16. [ ] Pile page: overview, time totals, works, notes, Narrow to the pile
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
17. [ ] Star and unstar anything (entity stars and time-subject stars behave separately)
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
18. [ ] Deep link `commonplace://` opens the app at the right place
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad

## Time

19. [ ] Start the timer on a subject (recent, search, pile, or new name); it survives leaving the page
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
20. [ ] Stop the timer and the entry is logged; a failed stop keeps the timer running
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
21. [ ] Change the running timer's subject; kind (reading/writing) toggles
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
22. [ ] Day view: entries listed, edited, deleted; daily and weekly summaries agree with the web
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
23. [ ] The running timer shows the same on web, iOS, and Mac (menu bar / lock screen / widget included)
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad

## Library and admin

24. [ ] Flip/Review: step through notes with the arrow keys and rate them
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
25. [ ] Import (`/load`): notes come in split by line for a work
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
26. [ ] Notes to file (`/file`): write notes out
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
27. [ ] Maintenance: run a task dry, then for real, and watch it finish
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
28. [ ] Settings: change server URL, log out, log out everywhere, change password
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad
29. [ ] Sign in fresh; a dropped session restores where you were
    - [ ] iOS
    - [ ] Mac
    - [ ] iPad

## Remaining parity gaps (Nov audit, Units 00–12)

Implemented and awaiting check-off runs above; these are still open:

- [ ] Screenshots both themes + narrow width for every page (gates all ticks)
- [ ] Runtime keyboard probe: plain keys vs typing contexts, duplicate winners
- [ ] Server probes (read-only): X-Total-Count, search fields, note/find
- [ ] Note detail: staged one-save model; image reader + fullscreen lightbox; block markdown
- [ ] Entities: 24px byline, two-row Work header editors, Missing/alias pages, ResultWork meta
- [ ] Find: 50-fetch client paging, tag-results mode, search-row citations
- [ ] Time: subject typeahead (vs menu picker), cards, manual/edit work link done via form check
- [ ] Flip: full note card in place; File inline filing; Recent pages; standalone Filter section
- [ ] Devices: iPad pass, menu-bar run, widgets/Live Activity, deep-link click-through
