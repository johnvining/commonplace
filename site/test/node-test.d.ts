// Minimal node declarations for tests only: the site tsconfig has
// no @types/node, but vitest runs test files in node, and one test
// reads a vendored file verbatim.
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: string): string
  export function readdirSync(path: string): string[]
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void
  export function mkdtempSync(prefix: string): string
  export function writeFileSync(path: string, data: string): void
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
}
declare module 'node:crypto' {
  export function createHash(algorithm: string): {
    update(data: string): { digest(encoding: string): string }
  }
}
declare module 'node:os' {
  export function tmpdir(): string
}
declare module 'node:child_process' {
  export function execFileSync(file: string, args: string[], options?: { stdio?: string }): unknown
}
declare module 'node:path' {
  export function join(...parts: string[]): string
}
declare const __dirname: string
