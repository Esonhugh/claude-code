import { rm } from 'fs/promises'
import * as React from 'react'
import { clearTrustedDeviceTokenCache } from '../../bridge/trustedDevice.js'
import { Box, Text } from '../../ink.js'
import { refreshGrowthBookAfterAuthChange } from '../../services/analytics/growthbook.js'
import {
  getGroveNoticeConfig,
  getGroveSettings,
} from '../../services/api/grove.js'
import {
  clearGeminiAuthCaches,
  getGeminiAuthPath,
} from '../../services/gemini-auth/storage.js'
import { revokeRecentMcpTokensOnLogout } from '../../services/mcp/auth.js'
import { getOpenAIAuthPath } from '../../services/openai-oauth/storage.js'
import { clearPolicyLimitsCache } from '../../services/policyLimits/index.js'
// flushTelemetry is loaded lazily to avoid pulling in ~1.1MB of OpenTelemetry at startup
import { clearRemoteManagedSettingsCache } from '../../services/remoteManagedSettings/index.js'
import {
  getChatGPTOAuthInfo,
  getClaudeAIOAuthTokens,
  getOpenAIApiKey,
  getOpenAIAuthInfo,
  removeApiKey,
} from '../../utils/auth.js'
import { clearBetasCaches } from '../../utils/betas.js'
import { saveGlobalConfig } from '../../utils/config.js'
import { gracefulShutdownSync } from '../../utils/gracefulShutdown.js'
import { getAPIProvider } from '../../utils/model/providers.js'
import { getSecureStorage } from '../../utils/secureStorage/index.js'
import { clearToolSchemaCache } from '../../utils/toolSchemaCache.js'
import { resetUserCache } from '../../utils/user.js'

export function formatUnrevokedMcpServersWarning(
  unrevokedServerNames: string[],
): string | null {
  if (unrevokedServerNames.length === 0) {
    return null
  }
  return `Local MCP OAuth tokens were cleared, but server-side token revocation could not be confirmed for: ${unrevokedServerNames.join(', ')}. Revoke access directly with the provider if needed.`
}

export async function performLogout({
  clearOnboarding = false,
  revokeMcpTokens = false,
  onMcpRevocationResult,
}: {
  clearOnboarding?: boolean
  revokeMcpTokens?: boolean
  onMcpRevocationResult?: (result: { unrevokedServerNames: string[] }) => void
}): Promise<void> {
  // Flush telemetry BEFORE clearing credentials to prevent org data leakage
  const { flushTelemetry } = await import(
    '../../utils/telemetry/instrumentation.js'
  )
  await flushTelemetry()

  if (revokeMcpTokens) {
    const revocationResult = await revokeRecentMcpTokensOnLogout()
    onMcpRevocationResult?.(revocationResult)
  }

  await removeApiKey()

  // Wipe all secure storage data on logout
  const secureStorage = getSecureStorage()
  secureStorage.delete()

  await clearAuthRelatedCaches()
  saveGlobalConfig(current => {
    const updated = { ...current }
    if (clearOnboarding) {
      updated.hasCompletedOnboarding = false
      updated.subscriptionNoticeCount = 0
      updated.hasAvailableSubscription = false
      if (updated.customApiKeyResponses?.approved) {
        updated.customApiKeyResponses = {
          ...updated.customApiKeyResponses,
          approved: [],
        }
      }
    }
    updated.oauthAccount = undefined
    return updated
  })
}

export type LogoutProvider = 'gemini' | 'openai' | 'anthropic'

export function getLogoutProviderLabel(provider: LogoutProvider): string {
  switch (provider) {
    case 'gemini':
      return 'Google Gemini'
    case 'openai':
      return 'OpenAI'
    case 'anthropic':
      return 'Anthropic'
  }
}

export async function performProviderLogout({
  clearOnboarding = true,
  revokeMcpTokens = false,
  onMcpRevocationResult,
}: {
  clearOnboarding?: boolean
  revokeMcpTokens?: boolean
  onMcpRevocationResult?: (result: { unrevokedServerNames: string[] }) => void
} = {}): Promise<LogoutProvider> {
  const apiProvider = getAPIProvider()
  if (apiProvider === 'gemini') {
    await rm(getGeminiAuthPath(), { force: true })
    clearGeminiAuthCaches()
    await clearAuthRelatedCaches()
    return 'gemini'
  }
  if (apiProvider === 'openai') {
    await rm(getOpenAIAuthPath(), { force: true })
    getOpenAIAuthInfo.cache?.clear?.()
    getChatGPTOAuthInfo.cache?.clear?.()
    getOpenAIApiKey.cache?.clear?.()
    await clearAuthRelatedCaches()
    return 'openai'
  }
  await performLogout({
    clearOnboarding,
    revokeMcpTokens,
    onMcpRevocationResult,
  })
  return 'anthropic'
}

// clearing anything memoized that must be invalidated when user/session/auth changes
export async function clearAuthRelatedCaches(): Promise<void> {
  // Clear the OAuth token cache
  getClaudeAIOAuthTokens.cache?.clear?.()
  clearGeminiAuthCaches()
  clearTrustedDeviceTokenCache()
  clearBetasCaches()
  clearToolSchemaCache()

  // Clear user data cache BEFORE GrowthBook refresh so it picks up fresh credentials
  resetUserCache()
  refreshGrowthBookAfterAuthChange()

  // Clear Grove config cache
  getGroveNoticeConfig.cache?.clear?.()
  getGroveSettings.cache?.clear?.()

  // Clear remotely managed settings cache
  await clearRemoteManagedSettingsCache()

  // Clear policy limits cache
  await clearPolicyLimitsCache()
}

export async function call(): Promise<React.ReactNode> {
  let unrevokedServerNames: string[] = []
  const provider = await performProviderLogout({
    clearOnboarding: true,
    revokeMcpTokens: true,
    onMcpRevocationResult: result => {
      unrevokedServerNames = result.unrevokedServerNames
    },
  })
  const label = getLogoutProviderLabel(provider)
  const warning = formatUnrevokedMcpServersWarning(unrevokedServerNames)
  const message = warning ? (
    <Box flexDirection="column">
      <Text>Successfully logged out from your {label} account.</Text>
      <Text color="warning">{warning}</Text>
    </Box>
  ) : (
    <Text>Successfully logged out from your {label} account.</Text>
  )

  setTimeout(() => {
    gracefulShutdownSync(0, 'logout')
  }, 200)

  return message
}
