import React, { useEffect, useRef } from 'react'
import {
  Compartment,
  EditorState,
  RangeSetBuilder,
  StateEffect,
} from '@codemirror/state'
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
  keymap,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import {
  findDislikedPhrases,
  findRepeatedWords,
  insertFootnote,
  normalizeBulletPaste,
  parseFootnotes,
  toggleBulletList,
} from './writingPure'

// Hybrid live-preview editor, Obsidian-style: there is no
// separate Preview or Edit mode. Markdown renders in place —
// headings sized, emphasis applied, links as link text, list
// markers as bullet dots with indent guides, Commonplace nicks
// as pills — and the syntax markers (`#`, `-`, `**`, backticks,
// link URLs) stay hidden until the cursor or selection is on
// the marker characters themselves, when the raw markdown
// reveals itself for editing. Cursor in the text a marker
// decorates (a list item, a heading, bold words) never undoes
// the preview, so moving through lines does not jump around.
// CodeMirror decorations/widgets keep caret, selection,
// wrapping, and undo exact.

const lineDeco = (cls: string) => Decoration.line({ class: cls })
const markDeco = (cls: string) => Decoration.mark({ class: cls })
const hideDeco = Decoration.replace({})
// A nick is a plain anchor with a real href, revealed or pill:
// Cmd/Ctrl/middle-click opens the record in a background tab; a
// plain click opens it in the material pane (mouseup handler).
const nickMarkDeco = (nick: string) =>
  Decoration.mark({
    tagName: 'a',
    class: 'md-nick',
    attributes: { 'data-nick': nick, href: `/${nick}`, title: `Open ${nick}` },
  })

class SpanWidget extends WidgetType {
  constructor(
    private cls: string,
    private text: string,
    private nick?: string,
    private footnote?: { label: string; kind: 'ref' | 'definition'; title: string }
  ) {
    super()
  }
  eq(other: SpanWidget) {
    return (
      other.cls === this.cls &&
      other.text === this.text &&
      other.nick === this.nick &&
      other.footnote?.label === this.footnote?.label &&
      other.footnote?.kind === this.footnote?.kind &&
      other.footnote?.title === this.footnote?.title
    )
  }
  toDOM() {
    const el = document.createElement(this.nick ? 'a' : 'span') as HTMLElement
    el.className = this.cls
    el.textContent = this.text
    if (this.nick) {
      el.dataset.nick = this.nick
      el.title = `Open ${this.nick}`
      ;(el as HTMLAnchorElement).href = `/${this.nick}`
      ;(el as HTMLAnchorElement).draggable = false
    }
    if (this.footnote) {
      el.dataset.footnote = this.footnote.label
      el.dataset.footnoteKind = this.footnote.kind
      el.title = this.footnote.title
    }
    return el
  }
  ignoreEvent() {
    return false
  }
}

class ImageWidget extends WidgetType {
  constructor(
    private src: string,
    private alt: string
  ) {
    super()
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt
  }
  toDOM() {
    const el = document.createElement('img')
    el.className = 'md-image'
    el.src = this.src
    el.alt = this.alt
    el.title = this.alt
    el.loading = 'lazy'
    return el
  }
}

// A hidden heading (hide-headers toggle): the whole heading
// line collapses to this small inline icon marker. Clicking it
// puts the cursor in the line, which reveals the raw heading
// for editing; the markdown itself is never touched.
class HeadingMarkerWidget extends WidgetType {
  constructor(
    private level: number,
    private title: string,
    private offset: number
  ) {
    super()
  }
  eq(other: HeadingMarkerWidget) {
    return (
      other.level === this.level &&
      other.title === this.title &&
      other.offset === this.offset
    )
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'md-heading-marker'
    el.dataset.headingOffset = String(this.offset)
    el.title = this.title
    el.setAttribute('aria-label', `Show heading: ${this.title}`)
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('width', '16')
    svg.setAttribute('height', '16')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '1.4')
    svg.setAttribute('stroke-linecap', 'round')
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', 'M2.5 3v10M8.5 3v10M2.5 8h6M11.5 5h2M11.5 8h2M11.5 11h2')
    svg.appendChild(path)
    el.appendChild(svg)
    const level = document.createElement('span')
    level.className = 'md-heading-marker-level'
    level.textContent = String(this.level)
    el.appendChild(level)
    return el
  }
  ignoreEvent() {
    return false
  }
}

const INLINE =
  /!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+\"[^\"]*\")?\)|(`[^`]+`)|\[\^([^\]\s]+)\](?!:)|\[([^\]]*)\]\(([^)]*)\)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\n]+\*|_[^_\n]+_)|(~~[^~]+~~)|\b(TODO|TK)\b|\b(START HERE)\b|:?\b([nwipa]\d{6})\b/g

// CommonMark thematic break: up to three leading spaces, then
// three or more of the same marker (`-`, `*`, or `_`), optionally
// separated by spaces/tabs, and nothing else on the line. Spaced
// forms (`- - -`, `* * *`) count, just like `---` / `***` / `___`;
// two markers (`- -`) or trailing text (`- - x`) do not.
const THEMATIC_BREAK =
  /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/

function buildDecorations(
  view: EditorView,
  dislikedPhrases: string[],
  // Word warnings (disliked phrases, repeated words) are for
  // the draft only — scraps and frozen versions stay clean.
  wordWarnings = true,
  hideHeaders = false
): DecorationSet {
  // Collected, then sorted: disliked-phrase marks overlap the
  // markdown marks, so additions are not in document order.
  const collected: { from: number; to: number; deco: Decoration }[] = []
  const builder = {
    add: (from: number, to: number, deco: Decoration) =>
      collected.push({ from, to, deco }),
  }
  const doc = view.state.doc
  const sel = view.state.selection.main
  const focused = view.hasFocus
  // Syntax reveals only on the marker characters themselves,
  // and only while this editor has focus. A caret reveals a
  // marker range [from, to) when it sits before one of its
  // characters; a caret at `to` is at the start of the decorated
  // text (a new bullet's content, a heading title, a bold word)
  // and keeps the preview. A selection reveals when it covers
  // any marker character. Whole-line constructs (a rule, a
  // fence, a hidden heading) are all marker, so the line test
  // stays for those; whole-syntax tokens (image, footnote ref,
  // nick) use the same test over their full range.
  const onMarker = (from: number, to: number) =>
    focused &&
    (sel.empty
      ? sel.head >= from && sel.head < to
      : sel.from < to && sel.to > from)
  const revealed = onMarker
  const lineTouched = (from: number, to: number) =>
    focused && sel.from <= to && sel.to >= from
  // Footnotes for the whole document: display numbers, definition
  // text for ref tooltips, and definition ranges for styling.
  const footnotes = parseFootnotes(doc.toString())
  const repeatedWords = wordWarnings ? findRepeatedWords(doc.toString()) : []
  const footnoteByLabel = new Map(
    footnotes.definitions.filter((d) => !d.duplicate).map((d) => [d.label, d])
  )
  const footnoteNumber = new Map<string, number>()
  for (const r of footnotes.refs) footnoteNumber.set(r.label, r.number)
  for (const d of footnotes.definitions)
    if (!footnoteNumber.has(d.label)) footnoteNumber.set(d.label, d.number)

  for (const { from, to } of view.visibleRanges) {
    let inFence = false
    const startLine = doc.lineAt(from).number
    for (let n = 1; n < startLine; n++) {
      if (/^\s*(```|~~~)/.test(doc.line(n).text)) inFence = !inFence
    }
    let pos = from
    while (pos <= to) {
      const line = doc.lineAt(pos)
      const text = line.text
      const lineRevealed = lineTouched(line.from, line.to)
      const add = (start: number, end: number, cls: string) => {
        if (end > start) builder.add(line.from + start, line.from + end, markDeco(cls))
      }
      const hide = (start: number, end: number) => {
        if (end > start) builder.add(line.from + start, line.from + end, hideDeco)
      }
      // A syntax marker: hidden in hybrid view, faint when the
      // cursor is in its token/line and it reveals.
      const marker = (start: number, end: number, show: boolean) => {
        if (show) add(start, end, 'md-marker')
        else hide(start, end)
      }
      const addNick = (start: number, end: number, nick: string, anchor = true) => {
        if (end <= start) return
        if (revealed(line.from + start, line.from + end)) {
          // Cursor in: raw form shows, backticks/colon faint,
          // the nick itself keeps the pill styling.
          const raw = text.slice(start, end)
          const nickAt = raw.indexOf(nick)
          marker(start, start + nickAt, true)
          builder.add(
            line.from + start + nickAt,
            line.from + start + nickAt + nick.length,
            anchor ? nickMarkDeco(nick) : markDeco('md-nick')
          )
          marker(start + nickAt + nick.length, end, true)
        } else {
          // Cursor out: a pill, no backticks, like Obsidian.
          builder.add(
            line.from + start,
            line.from + end,
            Decoration.replace({
              widget: new SpanWidget('md-nick-pill', nick, anchor ? nick : undefined),
            })
          )
        }
      }

      if (/^\s*(```|~~~)/.test(text)) {
        builder.add(line.from, line.from, lineDeco('md-fence'))
        if (lineRevealed) add(0, text.length, 'md-marker')
        else {
          const lang = text.replace(/^\s*(```|~~~)/, '').trim()
          builder.add(
            line.from,
            line.to,
            Decoration.replace({
              widget: new SpanWidget('md-fence-label', lang),
            })
          )
        }
        inFence = !inFence
      } else if (inFence) {
        builder.add(line.from, line.from, lineDeco('md-codeblock'))
      } else {
        const footnoteDef = text.match(/^[ \t]{0,3}(\[\^([^\]\s]+)\]:[ \t]?)/)
        const inFootnoteDef = footnotes.definitions.some(
          (d) => line.from > d.offset && line.from <= d.endOffset
        )
        const heading = text.match(/^(#{1,6})(\s+)(.*)$/)
        const quote = text.match(/^(\s*>\s?)(.*)$/)
        const list = text.match(/^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?/)
        const isHr = THEMATIC_BREAK.test(text)
        if (footnoteDef) {
          const label = footnoteDef[2]
          const def = footnoteByLabel.get(label)
          builder.add(line.from, line.from, lineDeco('md-footnote-def'))
          if (onMarker(line.from, line.from + footnoteDef[1].length)) {
            // Cursor on the marker characters: the raw marker
            // shows and stays clickable back to the reference.
            // Cursor in the definition text keeps the number
            // widget, which is clickable the same way.
            builder.add(
              line.from,
              line.from + footnoteDef[1].length,
              Decoration.mark({
                class: 'md-marker md-footnote-raw',
                attributes: {
                  'data-footnote': label,
                  'data-footnote-kind': 'definition',
                  title: 'Back to reference',
                },
              })
            )
          } else {
            builder.add(
              line.from,
              line.from + footnoteDef[1].length,
              Decoration.replace({
                widget: new SpanWidget(
                  'md-footnote-def-marker',
                  String(footnoteNumber.get(label) ?? label),
                  undefined,
                  { label, kind: 'definition', title: 'Back to reference' }
                ),
              })
            )
          }
          if (def?.orphan) add(footnoteDef[1].length, text.length, 'md-footnote-orphan')
        } else if (inFootnoteDef) {
          builder.add(line.from, line.from, lineDeco('md-footnote-def md-footnote-cont'))
        } else if (heading) {
          if (hideHeaders && !lineRevealed) {
            // Hidden: collapse the line to the icon marker.
            // Cursor in the line (click, arrows, outline jump)
            // reveals the raw heading below for editing.
            builder.add(line.from, line.from, lineDeco('md-heading-hidden'))
            builder.add(
              line.from,
              line.to,
              Decoration.replace({
                widget: new HeadingMarkerWidget(
                  heading[1].length,
                  heading[3].trim() || `Heading ${heading[1].length}`,
                  line.from + heading[1].length + heading[2].length
                ),
              })
            )
          } else {
            builder.add(line.from, line.from, lineDeco(`md-h${heading[1].length}`))
            // Hide-headers is the exception: cursor anywhere in
            // the collapsed line reveals the whole raw heading,
            // hashes included, or its text could not be edited.
            marker(
              0,
              heading[1].length + heading[2].length,
              hideHeaders
                ? lineRevealed
                : onMarker(line.from, line.from + heading[1].length + heading[2].length)
            )
          }
        } else if (isHr) {
          builder.add(line.from, line.from, lineDeco('md-hr'))
          if (lineRevealed) add(0, text.length, 'md-marker')
          else
            builder.add(
              line.from,
              line.to,
              Decoration.replace({ widget: new SpanWidget('md-hr-widget', '') })
            )
        } else if (quote) {
          builder.add(line.from, line.from, lineDeco('md-quote'))
          marker(0, quote[1].length, onMarker(line.from, line.from + quote[1].length))
        } else if (list) {
          const indent = list[1].replace(/\t/g, '  ').length
          const depth = Math.min(6, Math.floor(indent / 2))
          const ordered = /\d/.test(list[2])
          const markerEnd =
            list[1].length + list[2].length + list[3].length + (list[4]?.length || 0)
          // Raw only with the cursor/selection on the marker
          // characters (dash, number, checkbox), never merely
          // in the item text or at its start.
          const listRevealed = onMarker(
            line.from + list[1].length,
            line.from + markerEnd
          )
          builder.add(
            line.from,
            line.from,
            lineDeco(`md-list md-depth-${depth}`)
          )
          if (listRevealed) {
            // Same slot as the bullet widget: indent collapsed,
            // marker and its space in the fixed-width slot, depth
            // padding kept, so revealing shifts nothing.
            if (indent) hide(0, list[1].length)
            add(
              list[1].length,
              list[1].length + list[2].length + list[3].length,
              'md-list-marker md-list-marker-raw'
            )
            if (list[4]) {
              const at = list[1].length + list[2].length + list[3].length
              add(at, at + list[4].length, 'md-checkbox md-checkbox-raw')
              if (/[xX]/.test(list[4])) add(markerEnd, text.length, 'md-done')
            }
          } else {
            // Bullet dot (or the number) in a fixed-width slot,
            // indent spaces collapsed into the guide gutter.
            if (indent) hide(0, list[1].length)
            builder.add(
              line.from + list[1].length,
              line.from + list[1].length + list[2].length + list[3].length,
              Decoration.replace({
                widget: new SpanWidget(
                  list[4]
                    ? 'md-bullet-empty'
                    : ordered
                      ? 'md-list-number'
                      : 'md-bullet',
                  list[4] ? '' : ordered ? list[2] : '•'
                ),
              })
            )
            if (list[4]) {
              const at = list[1].length + list[2].length + list[3].length
              const checked = /[xX]/.test(list[4])
              builder.add(
                line.from + at,
                line.from + at + list[4].length,
                Decoration.replace({
                  widget: new SpanWidget(
                    'md-checkbox-widget' + (checked ? ' md-checkbox-done' : ''),
                    checked ? '☑' : '☐'
                  ),
                })
              )
              if (checked) add(at + list[4].length, text.length, 'md-done')
            }
          }
        } else if (/^\s*\|.*\|\s*$/.test(text)) {
          builder.add(line.from, line.from, lineDeco('md-table'))
        }
        const hiddenHeading = !!(heading && hideHeaders && !lineRevealed)
        // A rule line carries no prose: inline emphasis would
        // otherwise match inside `* * *` / `_ _ _` and overlap the
        // rule widget, and word warnings have nothing to scan.
        const hideInline = hiddenHeading || isHr
        // Inline formatting. Formatting can nest — emphasis,
        // strike, or code inside link text, and a link inside
        // emphasis — so links/emphasis recurse into their inner
        // span instead of consuming it whole. Code, images, and
        // footnote refs stay leaves; TODO/TK and nicks highlight
        // wherever they appear.
        // Spans disliked-phrase highlighting must not touch:
        // code, images, footnote refs, link URLs, nicks.
        const consumed: [number, number][] = []
        const scanInline = (segFrom: number, segTo: number, inLink = false): void => {
          const segment = text.slice(segFrom, segTo)
          const re = new RegExp(INLINE.source, 'g')
          let m: RegExpExecArray | null
          while ((m = re.exec(segment))) {
          const [whole, imgAlt, imgSrcAngle, imgSrcRaw, code, footnoteLabel, linkText, linkDest, bold, italic, strike, markerWord, startHere, nick] = m
          const at = segFrom + m.index
          const imgSrc = imgSrcAngle ?? imgSrcRaw
          if (imgSrc !== undefined || footnoteLabel !== undefined || code || nick || startHere)
            consumed.push([at, at + whole.length])
          else if (linkText !== undefined)
            consumed.push([at + 1 + linkText.length, at + whole.length])
          // Marker characters only: cursor in the decorated
          // text keeps the preview. Links reveal on their
          // brackets/URL, emphasis/code/strike on their opening
          // or closing marks; image, footnote ref, and nick are
          // whole-syntax tokens, revealed on any of their
          // characters. Nested formatting decides for itself,
          // so revealing a parent never undoes a child.
          const tokenRevealed =
            linkText !== undefined
              ? onMarker(line.from + at, line.from + at + 1) ||
                onMarker(
                  line.from + at + 1 + linkText.length,
                  line.from + at + whole.length
                )
              : bold || strike
                ? onMarker(line.from + at, line.from + at + 2) ||
                  onMarker(
                    line.from + at + whole.length - 2,
                    line.from + at + whole.length
                  )
                : (italic || code) && !code?.match(/^`:?[nwipa]\d{6}`$/)
                  ? onMarker(line.from + at, line.from + at + 1) ||
                    onMarker(
                      line.from + at + whole.length - 1,
                      line.from + at + whole.length
                    )
                  : revealed(line.from + at, line.from + at + whole.length)
          const codeNick = code?.match(/^`:?([nwipa]\d{6})`$/)
          if (imgSrc !== undefined) {
            if (tokenRevealed) add(at, at + whole.length, 'md-marker')
            else
              builder.add(
                line.from + at,
                line.from + at + whole.length,
                Decoration.replace({ widget: new ImageWidget(imgSrc, imgAlt || '') })
              )
          } else if (footnoteLabel !== undefined) {
            const def = footnoteByLabel.get(footnoteLabel)
            if (tokenRevealed) {
              builder.add(
                line.from + at,
                line.from + at + whole.length,
                Decoration.mark({
                  class: 'md-footnote-raw' + (def ? '' : ' md-footnote-missing'),
                  attributes: {
                    'data-footnote': footnoteLabel,
                    'data-footnote-kind': 'ref',
                    title: def ? def.text || `Footnote ${footnoteNumber.get(footnoteLabel)}` : 'Missing footnote definition — click to add',
                  },
                })
              )
            } else {
              builder.add(
                line.from + at,
                line.from + at + whole.length,
                Decoration.replace({
                  widget: new SpanWidget(
                    'md-footnote-ref' + (def ? '' : ' md-footnote-missing'),
                    String(footnoteNumber.get(footnoteLabel) ?? footnoteLabel),
                    undefined,
                    {
                      label: footnoteLabel,
                      kind: 'ref',
                      title: def
                        ? def.text || `Footnote ${footnoteNumber.get(footnoteLabel)}`
                        : 'Missing footnote definition — click to add',
                    }
                  ),
                })
              )
            }
          } else if (codeNick) addNick(at, at + whole.length, codeNick[1], !inLink)
          else if (code) {
            marker(at, at + 1, tokenRevealed)
            add(at + 1, at + whole.length - 1, 'md-code')
            marker(at + whole.length - 1, at + whole.length, tokenRevealed)
          } else if (linkText !== undefined) {
            marker(at, at + 1, tokenRevealed)
            // Link text is a plain anchor with the real href, so
            // Cmd/Ctrl/middle-click opens it in a background tab;
            // a plain click just places the cursor (click handler
            // below prevents navigation). Unsafe destinations
            // (javascript: and friends) stay plain styled text.
            const dest = (linkDest || '').trim()
            const href = dest.startsWith('<')
              ? dest.slice(1, dest.indexOf('>'))
              : dest.split(/\s+/)[0]
            if (!inLink && /^(https?:|mailto:|\/|#)/i.test(href)) {
              builder.add(
                line.from + at + 1,
                line.from + at + 1 + linkText.length,
                Decoration.mark({
                  tagName: 'a',
                  class: 'md-link',
                  attributes: { href, title: href },
                })
              )
            } else {
              add(at + 1, at + 1 + linkText.length, 'md-link')
            }
            marker(at + 1 + linkText.length, at + whole.length, tokenRevealed)
            scanInline(at + 1, at + 1 + linkText.length, true)
          } else if (bold) {
            marker(at, at + 2, tokenRevealed)
            add(at + 2, at + whole.length - 2, 'md-bold')
            marker(at + whole.length - 2, at + whole.length, tokenRevealed)
            scanInline(at + 2, at + whole.length - 2, inLink)
          } else if (italic) {
            marker(at, at + 1, tokenRevealed)
            add(at + 1, at + whole.length - 1, 'md-italic')
            marker(at + whole.length - 1, at + whole.length, tokenRevealed)
            scanInline(at + 1, at + whole.length - 1, inLink)
          } else if (strike) {
            marker(at, at + 2, tokenRevealed)
            add(at + 2, at + whole.length - 2, 'md-strike')
            marker(at + whole.length - 2, at + whole.length, tokenRevealed)
            scanInline(at + 2, at + whole.length - 2, inLink)
          } else if (markerWord) add(at, at + whole.length, `md-${markerWord.toLowerCase()}`)
          else if (startHere) add(at, at + whole.length, 'md-start-here')
          else if (nick) addNick(at, at + whole.length, nick, !inLink)
          }
        }
        if (!hideInline) scanInline(0, text.length)
        // Disliked phrases: a subtle wash + dotted underline,
        // wherever they appear in prose (not code/URLs/nicks).
        const disliked =
          wordWarnings && !hideInline
            ? findDislikedPhrases(text, dislikedPhrases)
            : []
        for (const hit of disliked) {
          if (consumed.some(([a, b]) => hit.from < b && hit.to > a)) continue
          builder.add(
            line.from + hit.from,
            line.from + hit.to,
            Decoration.mark({
              class: 'md-disliked',
              attributes: { title: `Disliked phrase: ${hit.phrase}` },
            })
          )
        }
        // Repeated unusual words: dotted underline only, at
        // every occurrence. Disliked phrases win overlaps.
        for (const hit of hideInline ? [] : repeatedWords) {
          if (hit.from < line.from || hit.to > line.to) continue
          const from = hit.from - line.from
          const to = hit.to - line.from
          if (consumed.some(([a, b]) => from < b && to > a)) continue
          if (disliked.some((d) => from < d.to && to > d.from)) continue
          builder.add(
            hit.from,
            hit.to,
            Decoration.mark({
              class: 'md-repeat',
              attributes: { title: `Repeated word: ${hit.word} ×${hit.count}` },
            })
          )
        }
      }
      if (line.to >= to) break
      pos = line.to + 1
    }
  }
  collected.sort(
    (a, b) =>
      a.from - b.from || a.deco.startSide - b.deco.startSide || b.to - a.to
  )
  const rangeBuilder = new RangeSetBuilder<Decoration>()
  for (const r of collected) rangeBuilder.add(r.from, r.to, r.deco)
  return rangeBuilder.finish()
}

// Dispatched when the disliked-phrase list changes, to rebuild
// decorations without touching the document.
const phrasesChanged = StateEffect.define<void>()

const livePreview = (
  getPhrases: () => string[],
  getWordWarnings: () => boolean,
  getHideHeaders: () => boolean
) =>
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, getPhrases(), getWordWarnings(), getHideHeaders())
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.focusChanged ||
          update.transactions.some((tr) =>
            tr.effects.some((e) => e.is(phrasesChanged))
          )
        )
          this.decorations = buildDecorations(
            update.view,
            getPhrases(),
            getWordWarnings(),
            getHideHeaders()
          )
      }
    },
    { decorations: (v) => v.decorations }
  )

// Markdown editing affordances: Enter continues a list (or
// quote), Enter on an empty item exits it, Tab/Shift-Tab
// indent/outdent, Cmd+B/I/K wrap bold/italic/link (allowed
// Cmd exceptions in a writing surface, like Cmd+S).
function continueList(view: EditorView): boolean {
  const sel = view.state.selection.main
  if (!sel.empty) return false
  const line = view.state.doc.lineAt(sel.head)
  // A thematic break (`---`, `- - -`, `* * *`, ...) only looks
  // like a list item to the pattern below; Enter must just split
  // the line, never continue it as another bullet.
  if (THEMATIC_BREAK.test(line.text)) return false
  const before = line.text.slice(0, sel.head - line.from)
  const list = before.match(/^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/)
  const quote = list ? null : before.match(/^(\s*>\s?)(.*)$/)
  if (!list && !quote) return false
  const rest = line.text.slice(sel.head - line.from)
  if (list) {
    const [, indent, marker, , checkbox, content] = list
    if (!content.trim() && !rest.trim()) {
      // Empty item: exit the list instead of another bullet.
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
      })
      return true
    }
    const next = /\d/.test(marker)
      ? marker.replace(/\d+/, (n) => String(parseInt(n, 10) + 1))
      : marker
    const insert = `\n${indent}${next} ${checkbox ? '[ ] ' : ''}`
    view.dispatch({
      changes: { from: sel.head, insert },
      selection: { anchor: sel.head + insert.length },
      scrollIntoView: true,
    })
    return true
  }
  if (!quote) return false
  const insert = `\n${quote[1]}`
  view.dispatch({
    changes: { from: sel.head, insert },
    selection: { anchor: sel.head + insert.length },
    scrollIntoView: true,
  })
  return true
}

function indentLines(view: EditorView, outdent: boolean): boolean {
  const sel = view.state.selection.main
  const fromLine = view.state.doc.lineAt(sel.from)
  const toLine = view.state.doc.lineAt(sel.to)
  // Single caret in plain text: Tab still inserts two spaces.
  if (sel.empty && !/^\s*([-*+]|\d+[.)])\s/.test(fromLine.text) && !outdent) {
    view.dispatch(view.state.replaceSelection('  '))
    return true
  }
  const changes: { from: number; to?: number; insert: string }[] = []
  for (let n = fromLine.number; n <= toLine.number; n++) {
    const line = view.state.doc.line(n)
    if (outdent) {
      const cut = line.text.match(/^( {1,2}|\t)/)
      if (cut) changes.push({ from: line.from, to: line.from + cut[0].length, insert: '' })
    } else if (line.text.trim()) {
      changes.push({ from: line.from, insert: '  ' })
    }
  }
  if (!changes.length) return outdent
  view.dispatch({ changes, scrollIntoView: true })
  return true
}

function wrapSelection(view: EditorView, mark: string): boolean {
  const sel = view.state.selection.main
  const text = view.state.sliceDoc(sel.from, sel.to)
  const already =
    view.state.sliceDoc(Math.max(0, sel.from - mark.length), sel.from) === mark &&
    view.state.sliceDoc(sel.to, sel.to + mark.length) === mark
  if (already) {
    view.dispatch({
      changes: [
        { from: sel.from - mark.length, to: sel.from, insert: '' },
        { from: sel.to, to: sel.to + mark.length, insert: '' },
      ],
      selection: { anchor: sel.from - mark.length, head: sel.to - mark.length },
    })
  } else {
    view.dispatch({
      changes: [
        { from: sel.from, insert: mark },
        { from: sel.to, insert: mark },
      ],
      selection: { anchor: sel.from + mark.length, head: sel.to + mark.length },
    })
  }
  return true
}

function insertLink(view: EditorView): boolean {
  const sel = view.state.selection.main
  const text = view.state.sliceDoc(sel.from, sel.to) || 'text'
  const insert = `[${text}](url)`
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: {
      anchor: sel.from + text.length + 3,
      head: sel.from + text.length + 6,
    },
  })
  return true
}


// Ctrl+Shift+B: make/unmake a bulleted list over the selected
// lines (same toggle as the selection-bar button). One change
// over the touched lines, selection preserved, one undo step.
function toggleBullets(view: EditorView): boolean {
  const sel = view.state.selection.main
  const doc = view.state.doc.toString()
  const r = toggleBulletList(doc, sel.from, sel.to)
  if (r.text === doc) return true
  const start = doc.lastIndexOf('\n', Math.max(0, sel.from - 1)) + 1
  let end = doc.indexOf('\n', sel.to)
  if (end === -1) end = doc.length
  view.dispatch({
    changes: { from: start, to: end, insert: r.text.slice(start, end + (r.text.length - doc.length)) },
    selection: { anchor: r.anchor, head: r.head },
    scrollIntoView: true,
  })
  return true
}

// Insert a footnote at the cursor and land in its new
// definition at the end of the document, ready to type.
function insertFootnoteAtCursor(view: EditorView): boolean {
  if (!view.state.facet(EditorView.editable)) return false
  const sel = view.state.selection.main
  const result = insertFootnote(view.state.doc.toString(), sel.to)
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: result.text },
    selection: { anchor: result.textOffset },
    scrollIntoView: true,
  })
  view.focus()
  return true
}

export interface LiveEditorProps {
  value: string
  readOnly: boolean
  dislikedPhrases?: string[]
  // Draft only: scraps/versions get no word warnings.
  wordWarnings?: boolean
  // Collapse heading lines to small icon markers; click to reveal.
  hideHeaders?: boolean
  ariaLabel: string
  onChange: (text: string) => void
  onCursor: (offset: number, text: string) => void
  onSelection?: (from: number, to: number, text: string) => void
  onNickClick: (nick: string) => void
  onFootnoteClick: (label: string, kind: 'ref' | 'definition') => void
  // Paste/drop of image files: caller uploads and inserts markdown.
  onImageFiles?: (files: File[], view: EditorView) => void
  registerView: (view: EditorView | null) => void
}

export default function LiveEditor(props: LiveEditorProps) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const propsRef = useRef(props)
  propsRef.current = props
  const editable = useRef(new Compartment())

  useEffect(() => {
    if (!host.current) return
    // A footnote/nick widget unrevealed at mousedown reveals its
    // raw form as the cursor lands, removing the widget from the
    // DOM — and Chrome then fires no click event at all (verified
    // in a real render; jsdom fireEvent.click hid this). So
    // activation happens on mouseup: remember the mousedown hit
    // and honor it if the pointer stayed put (a drag-select that
    // starts on a footnote/nick must not jump/open).
    let pendingFootnote: {
      label: string
      kind: 'ref' | 'definition'
      x: number
      y: number
    } | null = null
    let pendingNick: { nick: string; x: number; y: number } | null = null
    let pendingHeading: { offset: number; x: number; y: number } | null = null
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: propsRef.current.value,
        extensions: [
          history(),
          keymap.of([
            { key: 'Enter', run: continueList },
            { key: 'Tab', run: (v) => indentLines(v, false) },
            { key: 'Shift-Tab', run: (v) => indentLines(v, true) },
            { key: 'Mod-b', run: (v) => wrapSelection(v, '**') },
            { key: 'Mod-i', run: (v) => wrapSelection(v, '*') },
            { key: 'Mod-k', run: insertLink },
            { key: 'Ctrl-Shift-f', run: insertFootnoteAtCursor },
            { key: 'Ctrl-Shift-b', run: toggleBullets },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.lineWrapping,
          editable.current.of(EditorView.editable.of(!propsRef.current.readOnly)),
          livePreview(
            () => propsRef.current.dislikedPhrases || [],
            () => propsRef.current.wordWarnings !== false,
            () => !!propsRef.current.hideHeaders
          ),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) propsRef.current.onChange(update.state.doc.toString())
            if (update.selectionSet || update.docChanged) {
              propsRef.current.onCursor(
                update.state.selection.main.head,
                update.state.doc.toString()
              )
              const sel = update.state.selection.main
              propsRef.current.onSelection?.(
                sel.from, sel.to, update.state.doc.toString())
            }
          }),
          EditorView.domEventHandlers({
            paste: (event, v) => {
              const images = Array.from(event.clipboardData?.files || [])
                .filter((f) => f.type.startsWith('image/'))
              if (images.length && propsRef.current.onImageFiles && !propsRef.current.readOnly) {
                event.preventDefault()
                propsRef.current.onImageFiles(images, v)
                return true
              }
              const text = event.clipboardData?.getData('text/plain')
              if (!text) return false
              const sel = v.state.selection.main
              const line = v.state.doc.lineAt(sel.from)
              const normalized = normalizeBulletPaste(text, line.text)
              if (normalized == null) return false
              event.preventDefault()
              v.dispatch({
                changes: { from: sel.from, to: sel.to, insert: normalized },
                selection: { anchor: sel.from + normalized.length },
                scrollIntoView: true,
              })
              return true
            },
            drop: (event, v) => {
              const images = Array.from(event.dataTransfer?.files || [])
                .filter((f) => f.type.startsWith('image/'))
              if (!images.length || !propsRef.current.onImageFiles || propsRef.current.readOnly)
                return false
              event.preventDefault()
              const pos = v.posAtCoords({ x: event.clientX, y: event.clientY })
              if (pos != null) v.dispatch({ selection: { anchor: pos } })
              v.focus()
              propsRef.current.onImageFiles(images, v)
              return true
            },
            dragover: (event) => {
              if (Array.from(event.dataTransfer?.types || []).includes('Files')) {
                event.preventDefault()
                return true
              }
              return false
            },
            // Nick pills are inline links: a plain click opens
            // the record (the caller pushes it on the material
            // pane's stack). Cmd/Ctrl+click keeps the real nick
            // page in a background tab. Arrow the cursor into a
            // pill to reveal and edit its raw form.
            mousedown: (event) => {
              const fn = (event.target as HTMLElement).closest?.(
                '.md-footnote-ref, .md-footnote-raw, .md-footnote-def-marker'
              ) as HTMLElement | null
              pendingFootnote = fn?.dataset.footnote
                ? {
                    label: fn.dataset.footnote,
                    kind:
                      fn.dataset.footnoteKind === 'definition'
                        ? 'definition'
                        : 'ref',
                    x: event.clientX,
                    y: event.clientY,
                  }
                : null
              const el = (event.target as HTMLElement).closest?.(
                '.md-nick-pill, .md-nick'
              ) as HTMLElement | null
              pendingNick = el?.dataset.nick
                ? { nick: el.dataset.nick, x: event.clientX, y: event.clientY }
                : null
              const hm = (event.target as HTMLElement).closest?.(
                '.md-heading-marker'
              ) as HTMLElement | null
              pendingHeading =
                hm?.dataset.headingOffset != null
                  ? {
                      offset: Number(hm.dataset.headingOffset),
                      x: event.clientX,
                      y: event.clientY,
                    }
                  : null
              return false
            },
            mouseup: (event, v) => {
              const pending = pendingFootnote
              const nickPending = pendingNick
              const headingPending = pendingHeading
              pendingFootnote = null
              pendingNick = null
              pendingHeading = null
              const stayed = (pt: { x: number; y: number } | null) =>
                !!pt &&
                Math.hypot(event.clientX - pt.x, event.clientY - pt.y) < 5
              // Only the mousedown hit counts: dragging into a
              // footnote/nick and releasing there must not fire.
              const hit = pending && stayed(pending) ? pending : null
              if (hit && v.state.selection.main.empty) {
                propsRef.current.onFootnoteClick(hit.label, hit.kind)
                return true
              }
              // Hidden-heading marker: land the cursor in the
              // heading line so it reveals for editing.
              if (
                headingPending &&
                stayed(headingPending) &&
                v.state.selection.main.empty
              ) {
                v.dispatch({
                  selection: { anchor: headingPending.offset },
                  scrollIntoView: true,
                })
                v.focus()
                return true
              }
              const nick =
                nickPending && stayed(nickPending) ? nickPending.nick : null
              if (nick && v.state.selection.main.empty) {
                // Modified clicks belong to the anchor: Cmd/Ctrl/
                // middle-click opens /nick in a background tab.
                // Only a plain click opens the material pane.
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return false
                }
                propsRef.current.onNickClick(nick)
                return true
              }
              return false
            },
            // The nick anchor's default navigation is for modified
            // clicks only; a plain click already opened the pane
            // on mouseup.
            click: (event) => {
              const el = (event.target as HTMLElement).closest?.(
                'a.md-nick-pill, a.md-nick, a.md-link'
              )
              if (!el) return false
              if (
                event.button === 0 &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey
              ) {
                event.preventDefault()
                return true
              }
              return false
            },
          }),
          EditorView.contentAttributes.of({
            'aria-label': propsRef.current.ariaLabel,
            spellcheck: 'true',
          }),
        ],
      }),
    })
    viewRef.current = view
    propsRef.current.registerView(view)
    return () => {
      propsRef.current.registerView(null)
      view.destroy()
      viewRef.current = null
    }
    // Mount once; value/readOnly sync in effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // External change (file switch, restore, scrap move): replace
  // the document, keeping the caret where it was if it fits.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== props.value) {
      const head = Math.min(view.state.selection.main.head, props.value.length)
      view.dispatch({
        changes: { from: 0, to: current.length, insert: props.value },
        selection: { anchor: head },
      })
    }
  }, [props.value])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: editable.current.reconfigure(EditorView.editable.of(!props.readOnly)),
    })
  }, [props.readOnly])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: phrasesChanged.of() })
  }, [props.dislikedPhrases, props.wordWarnings, props.hideHeaders])

  return <div ref={host} className="writing-live" />
}
