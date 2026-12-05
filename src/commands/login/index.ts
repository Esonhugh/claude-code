import type { Command } from '../../commands.js'
import {
  getGeminiAuthInfo,
  getOpenAIAuthInfo,
  hasAnthropicApiKeyAuth,
} from '../../utils/auth.js'
import { isEnvTruthy } from '../../utils/envUtils.js'

export default () =>
  ({
    type: 'local-jsx',
    name: 'login',
    description: isEnvTruthy(process.env.CLAUDE_CODE_USE_OPENAI)
      ? getOpenAIAuthInfo()
        ? 'Switch OpenAI accounts'
        : 'Sign in with your OpenAI account'
      : isEnvTruthy(process.env.CLAUDE_CODE_USE_GEMINI)
        ? getGeminiAuthInfo()
          ? 'Update Gemini API key and base URL'
          : 'Configure Gemini API key and base URL'
        : hasAnthropicApiKeyAuth()
          ? 'Switch Anthropic accounts'
          : 'Sign in with your Anthropic account',
    isEnabled: () => !isEnvTruthy(process.env.DISABLE_LOGIN_COMMAND),
    load: () => import('./login.js'),
  }) satisfies Command
