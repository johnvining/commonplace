import { merge } from 'lodash'
import dotenv from 'dotenv'

// Load .env before reading anything. .env values do not override existing
// process.env (so CI / Docker can still set vars directly).
dotenv.config()

interface Secrets {
  jwt?: string
  jwtExp: string
  openaiorg?: string
  openaikey?: string
}

interface Config {
  env: string
  isDev: boolean
  port: number
  secrets: Secrets
  dbUrl: string
  imageStorePath: string
  // Where uploaded PDF bytes live, content-addressed by sha256.
  // PDF_STORE_PATH env wins; devconfig/prodconfig may set it too.
  pdfStorePath: string
}

const env = process.env.NODE_ENV || 'development'

// Secrets prefer env vars (suitable for production, CI, containers).
// devconfig.js / prodconfig.js can still supply them as a local fallback
// during development — but anything in .env wins.
const baseConfig = {
  env,
  isDev: env === 'development' || env === 'test',
  port: 3000,
  secrets: {
    jwt: process.env.JWT_SECRET,
    jwtExp: '100d',
    openaiorg: process.env.OPENAI_ORG,
    openaikey: process.env.OPENAI_API_KEY,
  },
}

let envConfig: Partial<Config> = {}

function loadFileConfigOrEmpty(path: string): Partial<Config> {
  try {
    return require(path).config ?? {}
  } catch {
    return {}
  }
}

switch (env) {
  case 'dev':
  case 'development':
    console.log('...using development config')
    envConfig = loadFileConfigOrEmpty('./devconfig')
    break
  case 'prod':
  case 'production':
    console.log('...using *production* config')
    envConfig = loadFileConfigOrEmpty('./prodconfig')
    break
  default:
    console.log('...using development config')
    envConfig = loadFileConfigOrEmpty('./devconfig')
}

// Non-secret config keeps the old behavior: file values override baseConfig
// defaults (port, etc). Secrets are overlaid below so env vars win.
const merged = merge({}, baseConfig, envConfig) as Config

// For secrets, env vars take precedence when defined; fall back to whatever
// the file supplied (already in merged.secrets after the merge above).
const envSecrets = Object.fromEntries(
  Object.entries(baseConfig.secrets).filter(([, v]) => v !== undefined && v !== '')
)
merged.secrets = { ...merged.secrets, ...envSecrets } as Secrets

// PDF bytes: env var wins, then file config, then a pdfs/ folder
// inside the image store (same volume and backup as note images,
// like scans/). data/files only if no image store is configured.
merged.pdfStorePath =
  process.env.PDF_STORE_PATH?.trim() ||
  merged.pdfStorePath ||
  (merged.imageStorePath ? merged.imageStorePath + '/pdfs' : 'data/files')

export default merged
