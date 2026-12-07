import { feature } from 'bun:bundle'
import * as React from 'react'
import { resetCostState } from '../../bootstrap/state.js'
import {
  clearTrustedDeviceToken,
  enrollTrustedDevice,
} from '../../bridge/trustedDevice.js'
import type { LocalJSXCommandContext } from '../../commands.js'
import { ConfigurableShortcutHint } from '../../components/ConfigurableShortcutHint.js'
import { ConsoleOAuthFlow } from '../../components/ConsoleOAuthFlow.js'
import { GeminiAuthFlow } from '../../components/GeminiAuthFlow.js'
import { OpenAIOAuthFlow } from '../../components/OpenAIOAuthFlow.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import { useMainLoopModel } from '../../hooks/useMainLoopModel.js'
import { Text } from '../../ink.js'
import { refreshGrowthBookAfterAuthChange } from '../../services/analytics/growthbook.js'
import { fetchBootstrapData } from '../../services/api/bootstrap.js'
import { refreshPolicyLimits } from '../../services/policyLimits/index.js'
import { refreshRemoteManagedSettings } from '../../services/remoteManagedSettings/index.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import { stripSignatureBlocks } from '../../utils/messages.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import {
  checkAndDisableAutoModeIfNeeded,
  checkAndDisableBypassPermissionsIfNeeded,
  resetAutoModeGateCheck,
  resetBypassPermissionsCheck,
} from '../../utils/permissions/bypassPermissionsKillswitch.js'
import { resetUserCache } from '../../utils/user.js'

export function shouldRunLoginSuccessSideEffects(success: boolean): boolean {
  return success
}

export async function call(
  onDone: LocalJSXCommandOnDone,
  context: LocalJSXCommandContext,
): Promise<React.ReactNode> {
  const wasGeminiProvider = isEnvTruthy(process.env.CLAUDE_CODE_USE_GEMINI)

  return (
    <Login
      onDone={async success => {
        const isOpenAIProvider = isEnvTruthy(process.env.CLAUDE_CODE_USE_OPENAI)
        const isGeminiProvider = isEnvTruthy(process.env.CLAUDE_CODE_USE_GEMINI)
        if (shouldRunLoginSuccessSideEffects(success)) {
          context.onChangeAPIKey()
          // Signature-bearing blocks (thinking, connector_text) are bound to the API key —
          // strip them so the new key doesn't reject stale signatures.
          context.setMessages(stripSignatureBlocks)
          // Post-login refresh logic. Keep in sync with onboarding in src/interactiveHelpers.tsx
          // Reset cost state when switching accounts
          resetCostState()
          // Clear user data cache BEFORE GrowthBook refresh so it picks up fresh credentials
          resetUserCache()
          // Increment authVersion to trigger re-fetching of auth-dependent data in hooks (e.g., MCP servers)
          context.setAppState(prev => ({
            ...prev,
            authVersion: prev.authVersion + 1,
          }))

          if (isGeminiProvider) {
            // Refresh Gemini model discovery with the newly configured key/base URL
            void fetchBootstrapData()
          }

          if (!isOpenAIProvider && !isGeminiProvider) {
            // Refresh remotely managed settings after login (non-blocking)
            void refreshRemoteManagedSettings()
            // Refresh policy limits after login (non-blocking)
            void refreshPolicyLimits()
            // Refresh GrowthBook after login to get updated feature flags (e.g., for claude.ai MCPs)
            refreshGrowthBookAfterAuthChange()
            // Clear any stale trusted device token from a previous account before
            // re-enrolling — prevents sending the old token on bridge calls while
            // the async enrollTrustedDevice() is in-flight.
            clearTrustedDeviceToken()
            // Enroll as a trusted device for Remote Control (10-min fresh-session window)
            void enrollTrustedDevice()
            // Reset killswitch gate checks and re-run with new org
            resetBypassPermissionsCheck()
            const appState = context.getAppState()
            void checkAndDisableBypassPermissionsIfNeeded(
              appState.toolPermissionContext,
              context.setAppState,
            )
            if (feature('TRANSCRIPT_CLASSIFIER')) {
              resetAutoModeGateCheck()
              void checkAndDisableAutoModeIfNeeded(
                appState.toolPermissionContext,
                context.setAppState,
                appState.fastMode,
              )
            }
          }
        }
        const message = !success
          ? 'Login interrupted'
          : isGeminiProvider && !wasGeminiProvider
            ? 'Gemini API key saved to ~/.gemini/auth.json and activated for this session (set CLAUDE_CODE_USE_GEMINI=1 for future sessions)'
            : 'Login successful'
        onDone(message)
      }}
    />
  )
}

export function Login(props: {
  onDone: (success: boolean, mainLoopModel: string) => void
  startingMessage?: string
}): React.ReactNode {
  const mainLoopModel = useMainLoopModel()
  const isOpenAIProvider = isEnvTruthy(process.env.CLAUDE_CODE_USE_OPENAI)
  const isGeminiProvider = isEnvTruthy(process.env.CLAUDE_CODE_USE_GEMINI)
  const [consoleFlowOwnsEsc, setConsoleFlowOwnsEsc] = React.useState(false)
  const childOwnsEsc =
    isOpenAIProvider || isGeminiProvider || consoleFlowOwnsEsc

  return (
    <Dialog
      title="Login"
      onCancel={() => props.onDone(false, mainLoopModel)}
      color="permission"
      isCancelActive={!childOwnsEsc}
      hideInputGuide={childOwnsEsc}
      inputGuide={exitState =>
        exitState.pending ? (
          <Text>Press {exitState.keyName} again to exit</Text>
        ) : (
          <ConfigurableShortcutHint
            action="confirm:no"
            context="Confirmation"
            fallback="Esc"
            description="cancel"
          />
        )
      }
    >
      {isOpenAIProvider ? (
        <OpenAIOAuthFlow
          onDone={() => props.onDone(true, mainLoopModel)}
          onExit={() => props.onDone(false, mainLoopModel)}
        />
      ) : isGeminiProvider ? (
        <GeminiAuthFlow
          onDone={() => props.onDone(true, mainLoopModel)}
          onExit={() => props.onDone(false, mainLoopModel)}
        />
      ) : (
        <ConsoleOAuthFlow
          onDone={() => props.onDone(true, mainLoopModel)}
          onCancel={() => props.onDone(false, mainLoopModel)}
          onOwnsEscChange={setConsoleFlowOwnsEsc}
          startingMessage={props.startingMessage}
        />
      )}
    </Dialog>
  )
}
