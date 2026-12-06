import { chmod, mkdir, writeFile } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import {
  DEFAULT_GEMINI_BASE_URL,
  getGeminiApiKey,
  getGeminiAuthInfo,
} from '../../utils/auth.js'

export type GeminiAuthDotJson = {
  GEMINI_API_KEY: string
  GEMINI_BASE_URL?: string
}

export function getGeminiAuthPath(
  homeDir: string = process.env.HOME ?? homedir(),
): string {
  return join(homeDir, '.gemini', 'auth.json')
}

export function clearGeminiAuthCaches(): void {
  getGeminiAuthInfo.cache.clear?.()
  getGeminiApiKey.cache.clear?.()
}

export async function saveGeminiAuth(
  config: { apiKey: string; baseUrl?: string },
  opts: { homeDir?: string } = {},
): Promise<string> {
  const home = opts.homeDir ?? process.env.HOME ?? homedir()
  const authPath = getGeminiAuthPath(home)
  const apiKey = config.apiKey.trim()
  if (!apiKey) {
    throw new Error('Gemini API key cannot be empty')
  }
  const normalizedBaseUrl = config.baseUrl?.trim()
  const payload: GeminiAuthDotJson = {
    GEMINI_API_KEY: apiKey,
    ...(normalizedBaseUrl && {
      GEMINI_BASE_URL: normalizedBaseUrl,
    }),
    ...(!normalizedBaseUrl && {
      GEMINI_BASE_URL: DEFAULT_GEMINI_BASE_URL,
    }),
  }

  await mkdir(join(home, '.gemini'), { recursive: true })
  await writeFile(authPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf-8',
    mode: 0o600,
  })
  await chmod(authPath, 0o600)
  clearGeminiAuthCaches()
  return authPath
}
