import React, { useEffect, useRef } from 'react'
import { Compartment, EditorState, RangeSetBuilder } from '@codemirror/state'
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  keymap,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'

// Obsidian-style live preview: raw markdown stays visible and
// editable, but is formatted in place — headings larger and
// bold, bold/italic/links/code styled, blockquotes and lists
// marked, TODO/TK and Commonplace nicks highlighted. Built on
// CodeMirror decorations, so caret, selection, wrapping, and
// undo stay exact (a textarea overlay cannot do larger
// headings without misaligning the caret).

const lineDeco = (cls: string) => Decoration.line({ class: cls })
const markDeco = (cls: string) => Decoration.mark({ class: cls })
const nickDeco = (nick: string) =>
  Decoration.mark({
    class: 'md-nick',
    attributes: { 'data-nick': nick, title: `Open ${nick}` },
  })

const INLINE =
  /(`[^`]+`)|\[([^\]]*)\]\(([^)]*)\)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\n]+\*|_[^_\n]+_)|(~~[^~]+~~)|\b(TODO|TK)\b|:?\b([nwipa]\d{6})\b/g

function buildDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  const doc = view.state.doc
  for (const { from, to } of view.visibleRanges) {
    // Fence state at the start of the visible range.
    let inFence = false
    const startLine = doc.lineAt(from).number
    for (let n = 1; n < startLine; n++) {
      if (/^\s*(```|~~~)/.test(doc.line(n).text)) inFence = !inFence
    }
    let pos = from
    while (pos <= to) {
      const line = doc.lineAt(pos)
      const text = line.text
      const add = (start: number, end: number, cls: string) => {
        if (end > start) builder.add(line.from + start, line.from + end, markDeco(cls))
      }
      const addNick = (start: number, end: number, nick: string) => {
        if (end > start) builder.add(line.from + start, line.from + end, nickDeco(nick))
      }
      if (/^\s*(```|~~~)/.test(text)) {
        builder.add(line.from, line.from, lineDeco('md-fence'))
        add(0, text.length, 'md-marker')
        inFence = !inFence
      } else if (inFence) {
        builder.add(line.from, line.from, lineDeco('md-codeblock'))
      } else {
        const heading = text.match(/^(#{1,6})(\s+)(.*)$/)
        const quote = text.match(/^(\s*>\s?)(.*)$/)
        const list = text.match(/^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?/)
        if (heading) {
          builder.add(line.from, line.from, lineDeco(`md-h${heading[1].length}`))
          add(0, heading[1].length + heading[2].length, 'md-marker')
        } else if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(text)) {
          builder.add(line.from, line.from, lineDeco('md-hr'))
          add(0, text.length, 'md-marker')
        } else if (quote) {
          builder.add(line.from, line.from, lineDeco('md-quote'))
          add(0, quote[1].length, 'md-marker')
        } else if (list) {
          builder.add(line.from, line.from, lineDeco('md-list'))
          add(list[1].length, list[1].length + list[2].length, 'md-list-marker')
          if (list[4]) {
            const at = list[1].length + list[2].length + list[3].length
            add(at, at + list[4].trimEnd().length, 'md-checkbox')
          }
        }
        // Inline formatting. Code and links consume their span;
        // TODO/TK and nicks highlight wherever they appear.
        INLINE.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = INLINE.exec(text))) {
          const [whole, code, linkText, , bold, italic, strike, marker, nick] = m
          const at = m.index
          const codeNick = code?.match(/^`:?([nwipa]\d{6})`$/)
          if (codeNick) addNick(at, at + whole.length, codeNick[1])
          else if (code) add(at, at + whole.length, 'md-code')
          else if (linkText !== undefined) {
            add(at, at + 1, 'md-marker')
            add(at + 1, at + 1 + linkText.length, 'md-link')
            add(at + 1 + linkText.length, at + whole.length, 'md-marker')
          } else if (bold) {
            add(at, at + 2, 'md-marker')
            add(at + 2, at + whole.length - 2, 'md-bold')
            add(at + whole.length - 2, at + whole.length, 'md-marker')
          } else if (italic) {
            add(at, at + 1, 'md-marker')
            add(at + 1, at + whole.length - 1, 'md-italic')
            add(at + whole.length - 1, at + whole.length, 'md-marker')
          } else if (strike) {
            add(at, at + 2, 'md-marker')
            add(at + 2, at + whole.length - 2, 'md-strike')
            add(at + whole.length - 2, at + whole.length, 'md-marker')
          } else if (marker) add(at, at + whole.length, `md-${marker.toLowerCase()}`)
          else if (nick) addNick(at, at + whole.length, nick)
        }
      }
      if (line.to >= to) break
      pos = line.to + 1
    }
  }
  return builder.finish()
}

const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = buildDecorations(view)
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged)
        this.decorations = buildDecorations(update.view)
    }
  },
  { decorations: (v) => v.decorations }
)

export interface LiveEditorProps {
  value: string
  readOnly: boolean
  ariaLabel: string
  onChange: (text: string) => void
  onCursor: (offset: number) => void
  onNickClick: (offset: number) => void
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
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: propsRef.current.value,
        extensions: [
          history(),
          keymap.of([
            {
              key: 'Tab',
              run: (v) => {
                v.dispatch(v.state.replaceSelection('  '))
                return true
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.lineWrapping,
          editable.current.of(EditorView.editable.of(!propsRef.current.readOnly)),
          livePreview,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) propsRef.current.onChange(update.state.doc.toString())
            if (update.selectionSet || update.docChanged)
              propsRef.current.onCursor(update.state.selection.main.head)
          }),
          EditorView.domEventHandlers({
            // Nicks are inline links in the editor too: a plain
            // click on one opens it (the caller pushes it on
            // this pane's stack). A drag-selection across a
            // nick does not count as a click on it.
            click: (event, v) => {
              const el = (event.target as HTMLElement).closest?.('.md-nick')
              if (el && v.state.selection.main.empty) {
                const offset = v.posAtCoords({ x: event.clientX, y: event.clientY })
                if (offset !== null) propsRef.current.onNickClick(offset)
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

  return <div ref={host} className="writing-live" />
}
