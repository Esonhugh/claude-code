/* eslint-disable custom-rules/no-process-exit -- CLI subcommand handler intentionally exits */

import {
  clearAuthRelatedCaches,
  formatUnrevokedMcpServersWarning,
  getLogoutProviderLabel,
  performLogout,
  performProviderLogout,
} from '../../commands/logout/logout.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../../services/analytics/index.js'
import { getSSLErrorHint } from '../../services/api/errorUtils.js'
import { fetchAndStoreClaudeCodeFirstTokenDate } from '../../services/api/firstTokenDate.js'
import {
  createAndStoreApiKey,
  fetchAndStoreUserRoles,
  refreshOAuthToken,
  shouldUseClaudeAIAuth,
  storeOAuthAccountInfo,
} from '../../services/oauth/client.js'
import { getOauthProfileFromOauthToken } from '../../services/oauth/getOauthProfile.js'
import { OAuthService } from '../../services/oauth/index.js'
import type { OAuthTokens } from '../../services/oauth/types.js'
import {
  clearOAuthTokenCache,
  getAnthropicApiKeyWithSource,
  getAuthTokenSource,
  getChatGPTAccountInformation,
  getGeminiAuthInfo,
  getOauthAccountInfo,
  getOpenAIAuthInfo,
  getSubscriptionType,
  isAnthropicAuthEnabled,
  isUsing3PServices,
  saveOAuthTokensIfNeeded,
  validateForceLoginOrg,
} from '../../utils/auth.js'
import { saveGlobalConfig } from '../../utils/config.js'
import { logForDebugging } from '../../utils/debug.js'
import { isAnalyticsDisabled } from '../../services/analytics/config.js'
import {
  getClaudeConfigHomeDir,
  isRunningOnHomespace,
} from '../../utils/envUtils.js'
import { errorMessage } from '../../utils/errors.js'
import { logError } from '../../utils/log.js'
import { getAPIProvider } from '../../utils/model/providers.js'
import { getInitialSettings } from '../../utils/settings/settings.js'
import { getProjectsDir } from '../../utils/sessionStoragePortable.js'
import { jsonStringify } from '../../utils/slowOperations.js'
import {
  buildAccountProperties,
  buildAPIProviderProperties,
} from '../../utils/status.js'

/**
 * Shared post-token-acquisition logic. Saves tokens, fetches profile/roles,
 * and sets up the local auth state.
 */
export async function installOAuthTokens(tokens: OAuthTokens): Promise<void> {
  // Clear old state before saving new credentials
  await performLogout({ clearOnboarding: false })

  // Reuse pre-fetched profile if available, otherwise fetch fresh
  const profile =
    tokens.profile ?? (await getOauthProfileFromOauthToken(tokens.accessToken))
  if (profile) {
    storeOAuthAccountInfo({
      accountUuid: profile.account.uuid,
      emailAddress: profile.account.email,
      organizationUuid: profile.organization.uuid,
      displayName: profile.account.display_name || undefined,
      hasExtraUsageEnabled:
        profile.organization.has_extra_usage_enabled ?? undefined,
      billingType: profile.organization.billing_type ?? undefined,
      subscriptionCreatedAt:
        profile.organization.subscription_created_at ?? undefined,
      accountCreatedAt: profile.account.created_at,
    })
  } else if (tokens.tokenAccount) {
    // Fallback to token exchange account data when profile endpoint fails
    storeOAuthAccountInfo({
      accountUuid: tokens.tokenAccount.uuid,
      emailAddress: tokens.tokenAccount.emailAddress,
      organizationUuid: tokens.tokenAccount.organizationUuid,
    })
  }

  const storageResult = saveOAuthTokensIfNeeded(tokens)
  clearOAuthTokenCache()

  if (storageResult.warning) {
    logEvent('tengu_oauth_storage_warning', {
      warning:
        storageResult.warning as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
  }

  // Roles and first-token-date may fail for limited-scope tokens (e.g.
  // inference-only from setup-token). They're not required for core auth.
  await fetchAndStoreUserRoles(tokens.accessToken).catch(err =>
    logForDebugging(String(err), { level: 'error' }),
  )

  if (shouldUseClaudeAIAuth(tokens.scopes)) {
    await fetchAndStoreClaudeCodeFirstTokenDate().catch(err =>
      logForDebugging(String(err), { level: 'error' }),
    )
  } else {
    // API key creation is critical for Console users — let it throw.
    const apiKey = await createAndStoreApiKey(tokens.accessToken)
    if (!apiKey) {
      throw new Error(
        'Unable to create API key. The server accepted the request but did not return a key.',
      )
    }
  }

  delete process.env.ANTHROPIC_AUTH_TOKEN
  if (!isRunningOnHomespace()) {
    delete process.env.ANTHROPIC_API_KEY
  }
  await clearAuthRelatedCaches()
}

export async function authLogin({
  email,
  sso,
  console: useConsole,
  claudeai,
}: {
  email?: string
  sso?: boolean
  console?: boolean
  claudeai?: boolean
}): Promise<void> {
  const activeProvider = getAPIProvider()
  if (activeProvider === 'gemini') {
    if (!process.stdin.isTTY) {
      process.stderr.write(
        'Interactive terminal required to configure Gemini credentials, or set GEMINI_API_KEY.\n',
      )
      process.exit(1)
    }
    const React = await import('react')
    const { createRoot } = await import('../../ink.js')
    const { KeybindingSetup } = await import(
      '../../keybindings/KeybindingProviderSetup.js'
    )
    const { AppStateProvider } = await import('../../state/AppState.js')
    const { GeminiAuthFlow } = await import('../../components/GeminiAuthFlow.js')
    const { getBaseRenderOptions } = await import('../../utils/renderOptions.js')
    const root = await createRoot(getBaseRenderOptions(false))
    const ok = await new Promise<boolean>(resolve => {
      root.render(
        React.createElement(
          AppStateProvider,
          null,
          React.createElement(
            KeybindingSetup,
            null,
            React.createElement(GeminiAuthFlow, {
              onDone: () => resolve(true),
              onExit: () => resolve(false),
            }),
          ),
        ),
      )
    })
    root.unmount()
    process.exit(ok ? 0 : 1)
  }

  if (activeProvider === 'openai') {
    if (!process.stdin.isTTY) {
      try {
        const { loginOpenAIWithOAuth } = await import(
          '../../services/openai-oauth/client.js'
        )
        await loginOpenAIWithOAuth({
          openBrowser: async url => {
            process.stdout.write(`Open this URL to sign in: ${url}\n`)
          },
          onAuthUrl: url => {
            process.stdout.write(`Open this URL to sign in: ${url}\n`)
          },
        })
        process.stdout.write('Login successful.\n')
        process.exit(0)
      } catch (err) {
        logError(err)
        process.stderr.write(`Login failed: ${errorMessage(err)}\n`)
        process.exit(1)
      }
    }
    const React = await import('react')
    const { createRoot } = await import('../../ink.js')
    const { KeybindingSetup } = await import(
      '../../keybindings/KeybindingProviderSetup.js'
    )
    const { AppStateProvider } = await import('../../state/AppState.js')
    const { OpenAIOAuthFlow } = await import(
      '../../components/OpenAIOAuthFlow.js'
    )
    const { getBaseRenderOptions } = await import('../../utils/renderOptions.js')
    const root = await createRoot(getBaseRenderOptions(false))
    const ok = await new Promise<boolean>(resolve => {
      root.render(
        React.createElement(
          AppStateProvider,
          null,
          React.createElement(
            KeybindingSetup,
            null,
            React.createElement(OpenAIOAuthFlow, {
              onDone: () => resolve(true),
              onExit: () => resolve(false),
            }),
          ),
        ),
      )
    })
    root.unmount()
    process.exit(ok ? 0 : 1)
  }

  if (useConsole && claudeai) {
    process.stderr.write(
      'Error: --console and --claudeai cannot be used together.\n',
    )
    process.exit(1)
  }

  const settings = getInitialSettings()
  // forceLoginMethod is a hard constraint (enterprise setting) — matches ConsoleOAuthFlow behavior.
  // Without it, --console selects Console; --claudeai (or no flag) selects claude.ai.
  const loginWithClaudeAi = settings.forceLoginMethod
    ? settings.forceLoginMethod === 'claudeai'
    : !useConsole
  const orgUUID = settings.forceLoginOrgUUID

  // Fast path: if a refresh token is provided via env var, skip the browser
  // OAuth flow and exchange it directly for tokens.
  const envRefreshToken = process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN
  if (envRefreshToken) {
    const envScopes = process.env.CLAUDE_CODE_OAUTH_SCOPES
    if (!envScopes) {
      process.stderr.write(
        'CLAUDE_CODE_OAUTH_SCOPES is required when using CLAUDE_CODE_OAUTH_REFRESH_TOKEN.\n' +
          'Set it to the space-separated scopes the refresh token was issued with\n' +
          '(e.g. "user:inference" or "user:profile user:inference user:sessions:claude_code user:mcp_servers").\n',
      )
      process.exit(1)
    }

    const scopes = envScopes.split(/\s+/).filter(Boolean)

    try {
      logEvent('tengu_login_from_refresh_token', {})

      const tokens = await refreshOAuthToken(envRefreshToken, { scopes })
      await installOAuthTokens(tokens)

      const orgResult = await validateForceLoginOrg()
      if (!orgResult.valid) {
        // @ts-ignore - recovered code
        process.stderr.write(orgResult.message + '\n')
        process.exit(1)
      }

      // Mark onboarding complete — interactive paths handle this via
      // the Onboarding component, but the env var path skips it.
      saveGlobalConfig(current => {
        if (current.hasCompletedOnboarding) return current
        return { ...current, hasCompletedOnboarding: true }
      })

      logEvent('tengu_oauth_success', {
        loginWithClaudeAi: shouldUseClaudeAIAuth(tokens.scopes),
      })
      process.stdout.write('Login successful.\n')
      process.exit(0)
    } catch (err) {
      logError(err)
      const sslHint = getSSLErrorHint(err)
      process.stderr.write(
        `Login failed: ${errorMessage(err)}\n${sslHint ? sslHint + '\n' : ''}`,
      )
      process.exit(1)
    }
  }

  const resolvedLoginMethod = sso ? 'sso' : undefined

  const oauthService = new OAuthService()

  try {
    logEvent('tengu_oauth_flow_start', { loginWithClaudeAi })

    const result = await oauthService.startOAuthFlow(
      async url => {
        process.stdout.write('Opening browser to sign in…\n')
        process.stdout.write(`If the browser didn't open, visit: ${url}\n`)
      },
      {
        loginWithClaudeAi,
        loginHint: email,
        loginMethod: resolvedLoginMethod,
        orgUUID,
      },
    )

    await installOAuthTokens(result)

    const orgResult = await validateForceLoginOrg()
    if (!orgResult.valid) {
      // @ts-ignore - recovered code
      process.stderr.write(orgResult.message + '\n')
      process.exit(1)
    }

    logEvent('tengu_oauth_success', { loginWithClaudeAi })

    process.stdout.write('Login successful.\n')
    process.exit(0)
  } catch (err) {
    logError(err)
    const sslHint = getSSLErrorHint(err)
    process.stderr.write(
      `Login failed: ${errorMessage(err)}\n${sslHint ? sslHint + '\n' : ''}`,
    )
    process.exit(1)
  } finally {
    oauthService.cleanup()
  }
}

const OAUTH_TOKEN_SOURCES = new Set<string>([
  'claude.ai',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CCR_OAUTH_TOKEN_FILE',
])

export async function authStatus(opts: {
  json?: boolean
  text?: boolean
}): Promise<void> {
  const apiProvider = getAPIProvider()
  const openAIAuth = apiProvider === 'openai' ? getOpenAIAuthInfo() : null
  const geminiAuth = apiProvider === 'gemini' ? getGeminiAuthInfo() : null

  const { source: tokenSource, hasToken } = getAuthTokenSource()
  const { source: apiKeySource } = getAnthropicApiKeyWithSource()
  const hasApiKeyEnvVar =
    !!process.env.ANTHROPIC_API_KEY && !isRunningOnHomespace()
  // An API key wins over these OAuth sources at request time, so report it.
  const authTokenSource =
    OAUTH_TOKEN_SOURCES.has(tokenSource) &&
    (apiKeySource !== 'none' || hasApiKeyEnvVar) &&
    !isAnthropicAuthEnabled()
      ? 'none'
      : tokenSource
  const oauthAccount = getOauthAccountInfo()
  const subscriptionType = getSubscriptionType()
  const using3P = isUsing3PServices()
  const chatGPTAccount = getChatGPTAccountInformation()
  const loggedIn =
    apiProvider === 'openai'
      ? Boolean(openAIAuth)
      : apiProvider === 'gemini'
        ? Boolean(geminiAuth)
        : hasToken || apiKeySource !== 'none' || hasApiKeyEnvVar || using3P

  // Determine auth method
  let authMethod: string = 'none'
  if (apiProvider === 'openai') {
    authMethod = !openAIAuth
      ? 'none'
      : openAIAuth.isChatGPT
        ? 'chatgpt'
        : 'api_key'
  } else if (apiProvider === 'gemini') {
    authMethod = geminiAuth ? 'api_key' : 'none'
  } else if (using3P) {
    authMethod = 'third_party'
  } else if (authTokenSource === 'claude.ai') {
    authMethod = 'claude.ai'
  } else if (authTokenSource === 'apiKeyHelper') {
    authMethod = 'api_key_helper'
  } else if (authTokenSource !== 'none') {
    authMethod = 'oauth_token'
  } else if (apiKeySource === 'ANTHROPIC_API_KEY' || hasApiKeyEnvVar) {
    authMethod = 'api_key'
  } else if (apiKeySource === '/login managed key') {
    authMethod = 'claude.ai'
  }

  if (opts.text) {
    const properties = [
      ...buildAccountProperties(),
      ...buildAPIProviderProperties(),
    ]
    let hasAuthProperty = false
    for (const prop of properties) {
      const value =
        typeof prop.value === 'string'
          ? prop.value
          : Array.isArray(prop.value)
            ? prop.value.join(', ')
            : null
      if (value === null || value === 'none') {
        continue
      }
      hasAuthProperty = true
      if (prop.label) {
        process.stdout.write(`${prop.label}: ${value}\n`)
      } else {
        process.stdout.write(`${value}\n`)
      }
    }
    if (!hasAuthProperty && hasApiKeyEnvVar && apiProvider === 'firstParty') {
      process.stdout.write('API key: ANTHROPIC_API_KEY\n')
    }
    if (!loggedIn) {
      process.stdout.write(
        'Not logged in. Run claude auth login to authenticate.\n',
      )
    }
  } else if (chatGPTAccount) {
    // No apiProvider: SDK hosts treat any non-firstParty value as a 3P
    // provider and hide the account and plan.
    const output = {
      loggedIn,
      authMethod: 'chatgpt',
      email: chatGPTAccount.email ?? null,
      orgName: chatGPTAccount.organization ?? null,
      subscriptionType: chatGPTAccount.subscription ?? null,
    }
    process.stdout.write(jsonStringify(output, null, 2) + '\n')
  } else {
    const resolvedApiKeySource =
      apiProvider === 'openai'
        ? !openAIAuth || openAIAuth.isChatGPT
          ? null
          : process.env.OPENAI_AUTH_TOKEN
            ? 'OPENAI_AUTH_TOKEN'
            : process.env.OPENAI_API_KEY
              ? 'OPENAI_API_KEY'
              : '~/.codex/auth.json'
        : apiProvider === 'gemini'
          ? !geminiAuth
            ? null
            : geminiAuth.source === 'env'
              ? 'GEMINI_API_KEY'
              : '~/.gemini/auth.json'
          : apiKeySource !== 'none'
            ? apiKeySource
            : hasApiKeyEnvVar
              ? 'ANTHROPIC_API_KEY'
              : null
    const output: Record<string, string | boolean | null> = {
      loggedIn,
      authMethod,
      apiProvider,
      analyticsDisabled: isAnalyticsDisabled(),
      projectsDirectory: getProjectsDir(),
      configDirectory: getClaudeConfigHomeDir(),
    }
    if (resolvedApiKeySource) {
      output.apiKeySource = resolvedApiKeySource
    }
    if (authMethod === 'claude.ai') {
      output.email = oauthAccount?.emailAddress ?? null
      output.orgId = oauthAccount?.organizationUuid ?? null
      output.orgName = oauthAccount?.organizationName ?? null
      output.subscriptionType = subscriptionType ?? null
    }

    process.stdout.write(jsonStringify(output, null, 2) + '\n')
  }
  process.exit(loggedIn ? 0 : 1)
}

export async function authLogout(): Promise<void> {
  let provider
  let unrevokedServerNames: string[] = []
  try {
    provider = await performProviderLogout({
      clearOnboarding: false,
      revokeMcpTokens: true,
      onMcpRevocationResult: result => {
        unrevokedServerNames = result.unrevokedServerNames
      },
    })
  } catch {
    process.stderr.write('Failed to log out.\n')
    process.exit(1)
  }
  const label = getLogoutProviderLabel(provider)
  process.stdout.write(`Successfully logged out from your ${label} account.\n`)
  const warning = formatUnrevokedMcpServersWarning(unrevokedServerNames)
  if (warning) {
    process.stderr.write(`Warning: ${warning}\n`)
  }
  process.exit(0)
}
