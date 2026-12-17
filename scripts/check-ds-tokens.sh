#!/usr/bin/env bash
# U1 token lint: fail on raw design literals the token layer owns.
#
# Enforced (zero tolerated outside DesignSystem.swift, which defines
# the primitives these wrap):
#   - off-scale or fractional font sizes in DS.ui/reading/mono calls
#     (on-scale: 10 micro, 11/12/13/14/16, 15 noteTitle/noteText, 20)
#   - raw .system(size:) fonts and the retired DS.serif (New York)
#   - numeric cornerRadius literals (use DS.Radius.*)
#   - the untokenized worn amber and raw .lineSpacing /
#     .monospacedDigit (use DS.worn / .dsLineHeight / .tabularDigits)
#   - raw horizontal margin literals (use DS.Space.*) so side
#     margins stay on the one token scale
#
# Not yet enforced: on-scale font literals spelled as numbers instead
# of DS.FontSize.* and other generic spacing literals — they migrate
# as their owning components are rebuilt (U2+).
set -u
cd "$(dirname "$0")/.." || exit 2
SRC="native/Sources/CommonplaceApp"
fail=0

check() { # description, extended-regex
    hits=$(grep -rnE "$2" "$SRC" --include='*.swift' | grep -v 'DesignSystem\.swift' || true)
    if [ -n "$hits" ]; then
        echo "FAIL: $1"
        echo "$hits"
        fail=1
    fi
}

check "fractional font size" 'DS\.(ui|reading|mono)\([0-9]+\.[0-9]'
check "off-scale font size (allowed 10,11,12,13,14,15,16,20)" \
    'DS\.(ui|reading|mono)\((9|17|18|19|21|22|23|24|25|26|27|28|29|3[0-9])([,)])'
check "raw .system font" '\.system\(size:'
check "DS.serif outside DesignSystem (use DS.reading / DS.pageTitle)" 'DS\.serif\('
check "numeric cornerRadius (use DS.Radius.*)" 'cornerRadius: [0-9]'
check "untokenized worn amber (use DS.worn)" '0\.769|196 / 255'
check "raw lineSpacing (use .dsLineHeight)" '\.lineSpacing\('
check "raw monospacedDigit (use .tabularDigits)" '\.monospacedDigit\(\)'
check "raw horizontal margin literal (use DS.Space.*)" '\.padding\(\.horizontal, [0-9]'
# U2 primitives: one owner each — deleted types and cursor/input
# shortcuts must not come back (Components.swift included here; the
# Tag component itself lives there, hence the constructor patterns).
check "handPointer cursor (use DSButtonStyle / dsHandCursor in DS only)" 'handPointer\(\)|NSCursor\.(pointingHand\.push|pop)'
check "deleted U2 types (use DSButtonStyle / Link / ClickableLabel / Tag)" 'DSButtonLabel|OpenInWebButton|labelAction\(|NoteTag\(|PileTag'
check "bare .dsInput() (pass the external FocusState binding)" '\.dsInput\(\)'
# U3 autocomplete: one yearsLabel owner (CommonplaceKit
# YearFormatting) — no per-page copies in the app target.
check "local yearsLabel (use CommonplaceKit yearsLabel)" 'func yearsLabel'
# U5 navigation: one Route enum + AppRouter (Navigation.swift) —
# the string sections, single-slot entity route, pending slots,
# and string notifications it replaced must not come back.
check "retired U5 routing (use Route + AppRouter)" 'entityRoute|pendingFind|pendingTimeSubject|macSection|macNewNote|QuickRoute'
# U4 keyboard: one router (KeyboardRouter.swift + Kit ShortcutTable)
# owns every non-Cmd key — hidden shortcut buttons and the retired
# per-page shortcut groups must not come back.
check "hidden shortcut button (register a KeyboardScope instead)" 'Button\(""\)'
check "retired U4 shortcut groups (use keyboardShortcuts/keyboardScope)" 'EntityShortcutButtons|globalShortcutButtons|noteListShortcutButtons|noteShortcutButtons'
# U6 markdown/citation/status: user text is never interpolated into
# a markdown string (flow text is plain Text; blocks go through Kit
# markdownBlocks/markdownInline), and the status line shows only on
# the note's own page and in Flip.
check "markdown-string interpolation of user text (use plain Text / Kit markdownInline)" '"\*\\\("|"\*\*\\\("|md \+='
# U7 note reading: the displayTitle/displayText cascade is deleted
# (each presentation keeps its own web fallback in Kit NoteListCore),
# and adopted note lists replace-page through NoteListView — no
# append ("Load more") paging in the hosts that adopted it.
check "displayTitle/displayText cascade (use Kit per-presentation fallbacks)" '\.displayTitle|\.displayText|var displayTitle|var displayText'
append_hits=$(grep -rn '"Load more"' "$SRC/NotesView.swift" "$SRC/FileListView.swift" "$SRC/ReadView.swift" || true)
if [ -n "$append_hits" ]; then
    echo "FAIL: append paging in an adopted NoteListView host (U7 replace-paging)"
    echo "$append_hits"
    fail=1
fi
status_hits=$(grep -rn 'NoteStatusLine' "$SRC" --include='*.swift' | grep -vE 'Components\.swift|NoteDetailView\.swift|FlipView\.swift' || true)
if [ -n "$status_hits" ]; then
    echo "FAIL: NoteStatusLine outside note page / Flip (U6)"
    echo "$status_hits"
    fail=1
fi
# U8 note editing: ideas/piles save immediately in their own modes
# (no staged diff applied on Save), the scalar save is the one
# NotePutBody PUT, text autosizes unbounded (no 360pt cap), and
# compact/full is never reset on entering Edit.
u8_hits=$(grep -rnE 'originalPiles|originalIdeas|, 360\)' "$SRC/NoteDetailView.swift" || true)
if [ -n "$u8_hits" ]; then
    echo "FAIL: staged pile/idea diff-save or capped autosize (U8: immediate modes, one PUT, unbounded)"
    echo "$u8_hits"
    fail=1
fi
u8_reset=$(grep -rn 'fewerFields = ' "$SRC/NoteDetailView.swift" | grep -v '@State' | grep -v 'fewerFields.toggle' || true)
if [ -n "$u8_reset" ]; then
    echo "FAIL: compact/full reset outside its declaration/toggle (U8: persists for page life)"
    echo "$u8_reset"
    fail=1
fi

# U9 entities: delete confirms name the record (never a generic
# "Delete this X?"), and `v` is a route, never a local hide toggle.
u9_hits=$(grep -rnE 'confirmationDialog\("Delete this|notesOnly\.toggle' "$SRC/EntityViews.swift" "$SRC/PileDetailView.swift" || true)
if [ -n "$u9_hits" ]; then
    echo "FAIL: generic delete confirm or local v-hide (U9: name the record; v is a route)"
    echo "$u9_hits"
    fail=1
fi

# U10 search: Find is a Route value (query + category) rendered by
# FindView — the old in-page SearchView machinery (colon chips,
# create-note-from-search, append paging) must not come back, and
# QuickBar Enter must never pick the default first suggestion
# (fresh exact-or-find via Kit quickBarExactMatchId instead).
u10_hits=$(grep -rnE 'applyPrefix|createNoteFromSearch|displayLimit|"Load more results"' "$SRC/SearchView.swift" || true)
if [ -n "$u10_hits" ]; then
    echo "FAIL: in-page search machinery (U10: FindView route, replace-paging 20)"
    echo "$u10_hits"
    fail=1
fi
u10_qb=$(grep -rn 'navigate(to: .notes)' "$SRC/QuickBarView.swift" || true)
if [ -n "$u10_qb" ]; then
    echo "FAIL: QuickBar view command navigates (U10: set view + close only)"
    echo "$u10_qb"
    fail=1
fi

# U11 chrome/auth: blank-while-checking (no spinner at the gate),
# cold failures are "unreachable" via Kit authCheckOutcome (only
# 401 signs out), and Settings has one host (no Settings scene).
u11_hits=$(grep -rnE 'ProgressView\("Checking session|Settings \{' "$SRC/CommonplaceApp.swift" || true)
if [ -n "$u11_hits" ]; then
    echo "FAIL: auth-gate spinner or duplicate Settings scene (U11: blank gate, single Settings host)"
    echo "$u11_hits"
    fail=1
fi

# U13 surfaces: Flip renders through NoteListView FULL (no bespoke
# card editor), Maintenance polls at 1s (not 1.5s/bounded), and
# pins never label with the raw id ("Untitled" fallback).
u13_hits=$(grep -rnE 'editingCard|Edit in place|1_500_000_000|0\.\.<120|label \?\? (p|pin)\.id|p\.label \?\? p\.id' "$SRC/FlipView.swift" "$SRC/MaintenanceView.swift" "$SRC/PinsView.swift" "$SRC/MacRootView.swift" || true)
if [ -n "$u13_hits" ]; then
    echo "FAIL: bespoke flip card, bounded/slow maintenance poll, or raw-id pin label (U13)"
    echo "$u13_hits"
    fail=1
fi

# U12 time/timer: ONE validated stop path (AppState.stopAndLogTimer)
# and ONE Kit subject service — no per-surface stop/log copies, no
# first-recent auto-select, no silent stop catch, and the widget
# never claims running without a landed PUT.
u12_hits=$(grep -rnE 'finishStop|func log\(key|selection = first\.key|Keep the timer running so no time is lost' "$SRC/TimeView.swift" "$SRC/AppState.swift" || true)
if [ -n "$u12_hits" ]; then
    echo "FAIL: duplicate stop path, subject auto-select, or silent stop catch (U12: one validated stop)"
    echo "$u12_hits"
    fail=1
fi
u12_widget=$(grep -rn '_ = try? await URLSession.shared.data' native/Widgets/CommonplaceWidgets.swift || true)
if [ -n "$u12_widget" ]; then
    echo "FAIL: widget shows running without checking the PUT (U12: widget honesty)"
    echo "$u12_widget"
    fail=1
fi

if [ "$fail" -eq 0 ]; then
    echo "check-ds-tokens: clean"
fi
exit "$fail"
