// Minimal node declarations for tests only: the site tsconfig has
// no @types/node, but vitest runs test files in node, and one test
// reads a vendored file verbatim.
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: string): string
}
declare module 'node:path' {
  export function join(...parts: string[]): string
}
declare const __dirname: string
