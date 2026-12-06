import { getGeminiApiKey } from './auth.js'
import { isEnvTruthy } from './envUtils.js'

export function shouldShowGeminiAutoLogin(): boolean {
  return isEnvTruthy(process.env.CLAUDE_CODE_USE_GEMINI) && !getGeminiApiKey()
}
