import { getGeminiApiKey } from './auth.js'
import { isEnvTruthy } from './envUtils.js'

export function shouldShowGeminiAutoLogin(): boolean {
  return (
    isEnvTruthy(process.env.CLAUDE_CODE_USE_GEMINI) &&
    !process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET &&
    !process.env.CLAUDE_CODE_SSH_PROXY_URL &&
    process.env.CLAUDE_CODE_SSH_STDIO_PROXY !== '1' &&
    !getGeminiApiKey()
  )
}
