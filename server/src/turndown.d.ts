// turndown ships no types and @types/turndown is not installed; this is
// the slice articleFetch uses.
declare module 'turndown' {
  interface TurndownOptions {
    headingStyle?: 'setext' | 'atx'
    hr?: string
    bulletListMarker?: '-' | '+' | '*'
    codeBlockStyle?: 'indented' | 'fenced'
    fence?: string
    emDelimiter?: '_' | '*'
    strongDelimiter?: '__' | '**'
    linkStyle?: 'inlined' | 'referenced'
    linkReferenceStyle?: 'full' | 'collapsed' | 'shortcut'
  }
  class TurndownService {
    constructor(options?: TurndownOptions)
    turndown(html: string): string
    remove(selector: string | string[]): this
  }
  export default TurndownService
}
