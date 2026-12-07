import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from 'src/services/analytics/index.js'
import { isAnt } from 'src/utils/userType.js'
import { installOAuthTokens } from '../cli/handlers/auth.js'
import { useTerminalSize } from '../hooks/useTerminalSize.js'
import { setClipboard } from '../ink/termio/osc.js'
import { useTerminalNotification } from '../ink/useTerminalNotification.js'
import { Box, Link, Text, useInput } from '../ink.js'
import { useKeybinding } from '../keybindings/useKeybinding.js'
import { getSSLErrorHint } from '../services/api/errorUtils.js'
import { sendNotification } from '../services/notifier.js'
import { OAuthService } from '../services/oauth/index.js'
import {
  clearOAuthTokenCache,
  getOauthAccountInfo,
  isValidApiKey,
  saveApiKey,
  validateForceLoginOrg,
  validateHttpBaseUrl,
} from '../utils/auth.js'
import { saveGlobalConfig } from '../utils/config.js'
import { isRunningOnHomespace } from '../utils/envUtils.js'
import { errorMessage } from '../utils/errors.js'
import { logError } from '../utils/log.js'
import { getSecureStorage } from '../utils/secureStorage/index.js'
import {
  getSettings_DEPRECATED,
  updateSettingsForSource,
} from '../utils/settings/settings.js'
import type { SettingsJson } from '../utils/settings/types.js'
import { Select } from './CustomSelect/select.js'
import { KeyboardShortcutHint } from './design-system/KeyboardShortcutHint.js'
import { Spinner } from './Spinner.js'
import TextInput from './TextInput.js'

type Props = {
  onDone(): void
  onCancel?: () => void
  startingMessage?: string
  mode?: 'login' | 'setup-token'
  forceLoginMethod?: 'claudeai' | 'console'
  /** Reports when this flow owns Esc (sub-steps/inputs) so a wrapping Dialog yields confirm:no. */
  onOwnsEscChange?: (ownsEsc: boolean) => void
}

type OAuthStatus =
  | { state: 'idle' } // Initial state, waiting to select login method
  | {
      state: 'anthropic_api_key'
      value: string
      cursorOffset: number
      validationError?: string
    }
  | {
      state: 'anthropic_base_url'
      apiKey: string
      value: string
      cursorOffset: number
      validationError?: string
    }
  | { state: 'saving_api_key' }
  | { state: 'platform_setup' } // Show platform setup info (Bedrock/Vertex/Foundry)
  | { state: 'ready_to_start' } // Flow started, waiting for browser to open
  | { state: 'waiting_for_login'; url: string } // Browser opened, waiting for user to login
  | { state: 'creating_api_key' } // Got access token, creating API key
  | { state: 'about_to_retry'; nextState: OAuthStatus }
  | { state: 'success'; token?: string }
  | {
      state: 'error'
      message: string
      toRetry?: OAuthStatus
    }

type UrlCopyState = 'idle' | 'copied' | 'failed'

const PASTE_HERE_MSG = 'Paste code here if prompted > '

export function ConsoleOAuthFlow({
  onDone,
  onCancel,
  startingMessage,
  mode = 'login',
  forceLoginMethod: forceLoginMethodProp,
  onOwnsEscChange,
}: Props): React.ReactNode {
  const settings = getSettings_DEPRECATED() || {}
  const forceLoginMethod = forceLoginMethodProp ?? settings.forceLoginMethod
  const orgUUID = settings.forceLoginOrgUUID
  const canGoBack = mode !== 'setup-token' && !forceLoginMethod
  const forcedMethodMessage =
    forceLoginMethod === 'claudeai'
      ? 'Login method pre-selected: Subscription Plan (Claude Pro/Max)'
      : forceLoginMethod === 'console'
        ? 'Login method pre-selected: API Usage Billing (Anthropic Console)'
        : null

  const terminal = useTerminalNotification()

  const [oauthStatus, setOAuthStatus] = useState<OAuthStatus>(() => {
    if (mode === 'setup-token') {
      return { state: 'ready_to_start' }
    }
    if (forceLoginMethod === 'claudeai' || forceLoginMethod === 'console') {
      return { state: 'ready_to_start' }
    }
    return { state: 'idle' }
  })

  const [pastedCode, setPastedCode] = useState('')
  const [cursorOffset, setCursorOffset] = useState(0)
  const oauthServiceRef = useRef<OAuthService>(new OAuthService())
  const oauthAttemptRef = useRef(0)
  const pastePromptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const urlCopiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [loginWithClaudeAi, setLoginWithClaudeAi] = useState(() => {
    // Use Claude AI auth for setup-token mode to support user:inference scope
    return mode === 'setup-token' || forceLoginMethod === 'claudeai'
  })
  // After a few seconds we suggest the user to copy/paste url if the
  // browser did not open automatically. In this flow we expect the user to
  // copy the code from the browser and paste it in the terminal
  const [showPastePrompt, setShowPastePrompt] = useState(false)
  const [urlCopyState, setUrlCopyState] = useState<UrlCopyState>('idle')

  const textInputColumns = useTerminalSize().columns - PASTE_HERE_MSG.length - 1

  const ownsEsc = oauthStatus.state !== 'idle'
  useEffect(() => {
    onOwnsEscChange?.(ownsEsc)
  }, [onOwnsEscChange, ownsEsc])
  useEffect(() => {
    return () => {
      onOwnsEscChange?.(false)
    }
  }, [onOwnsEscChange])

  // Log forced login method on mount
  useEffect(() => {
    if (forceLoginMethod === 'claudeai') {
      logEvent('tengu_oauth_claudeai_forced', {})
    } else if (forceLoginMethod === 'console') {
      logEvent('tengu_oauth_console_forced', {})
    }
  }, [forceLoginMethod])

  // Retry logic
  useEffect(() => {
    if (oauthStatus.state === 'about_to_retry') {
      const timer = setTimeout(setOAuthStatus, 1000, oauthStatus.nextState)
      return () => clearTimeout(timer)
    }
  }, [oauthStatus])

  const cancelInFlightOAuth = useCallback(() => {
    oauthAttemptRef.current += 1
    oauthServiceRef.current.cleanup()
    oauthServiceRef.current = new OAuthService()
    if (pastePromptTimerRef.current) {
      clearTimeout(pastePromptTimerRef.current)
      pastePromptTimerRef.current = null
    }
    if (urlCopiedTimerRef.current) {
      clearTimeout(urlCopiedTimerRef.current)
      urlCopiedTimerRef.current = null
    }
    setShowPastePrompt(false)
    setPastedCode('')
    setCursorOffset(0)
    setUrlCopyState('idle')
  }, [])

  const handleGoBackOrCancel = useCallback(() => {
    cancelInFlightOAuth()
    if (canGoBack) {
      setOAuthStatus({ state: 'idle' })
    } else {
      onCancel?.()
    }
  }, [canGoBack, cancelInFlightOAuth, onCancel])

  const triggerCopyUrl = useCallback((url: string) => {
    if (urlCopiedTimerRef.current) {
      clearTimeout(urlCopiedTimerRef.current)
    }
    setUrlCopyState('copied')
    void setClipboard(url)
      .then(raw => {
        if (raw) process.stdout.write(raw)
      })
      .catch(() => {
        setUrlCopyState('failed')
      })
    urlCopiedTimerRef.current = setTimeout(() => {
      setUrlCopyState('idle')
      urlCopiedTimerRef.current = null
    }, 3000)
  }, [])

  const handlePastedCodeChange = useCallback(
    (value: string) => {
      if (
        pastedCode === '' &&
        value.toLowerCase() === 'c' &&
        oauthStatus.state === 'waiting_for_login' &&
        showPastePrompt
      ) {
        triggerCopyUrl(oauthStatus.url)
        setPastedCode('')
        setCursorOffset(0)
        return
      }
      setPastedCode(value)
    },
    [pastedCode, oauthStatus, showPastePrompt, triggerCopyUrl],
  )

  const handleAnthropicApiKeySubmit = useCallback((value: string) => {
    const apiKey = value.trim()
    if (!apiKey) {
      setOAuthStatus({
        state: 'anthropic_api_key',
        value: '',
        cursorOffset: 0,
        validationError: 'Anthropic API key cannot be empty',
      })
      return
    }
    if (!isValidApiKey(apiKey)) {
      setOAuthStatus({
        state: 'anthropic_api_key',
        value,
        cursorOffset: value.length,
        validationError:
          'Invalid API key format. API key must contain only alphanumeric characters and ._~:+/=-.',
      })
      return
    }
    const defaultUrl = (process.env.ANTHROPIC_BASE_URL ?? '').trim()
    setOAuthStatus({
      state: 'anthropic_base_url',
      apiKey,
      value: defaultUrl,
      cursorOffset: defaultUrl.length,
    })
  }, [])

  const handleAnthropicBaseUrlSubmit = useCallback(
    async (value: string) => {
      if (oauthStatus.state !== 'anthropic_base_url') return
      const apiKey = oauthStatus.apiKey
      const validated = validateHttpBaseUrl(value, 'ANTHROPIC_BASE_URL')
      if ('error' in validated) {
        setOAuthStatus({
          state: 'anthropic_base_url',
          apiKey,
          value,
          cursorOffset: value.length,
          validationError: validated.error,
        })
        return
      }

      setOAuthStatus({ state: 'saving_api_key' })
      try {
        await saveApiKey(apiKey)
        // Clear any previously saved Claude.ai OAuth token so the new API key
        // takes effect immediately without wiping unrelated stored credentials.
        const storage = getSecureStorage() as unknown as {
          read(): Record<string, unknown> | null | undefined
          update(data: Record<string, unknown>): void
        }
        const stored = storage.read()
        if (stored && 'claudeAiOauth' in stored && stored.claudeAiOauth) {
          const { claudeAiOauth: _, ...rest } = stored
          storage.update(rest)
          saveGlobalConfig(current => ({ ...current, oauthAccount: undefined }))
          clearOAuthTokenCache()
        }
        delete process.env.ANTHROPIC_AUTH_TOKEN
        if (!isRunningOnHomespace()) {
          delete process.env.ANTHROPIC_API_KEY
        }
        if (validated.value) {
          process.env.ANTHROPIC_BASE_URL = validated.value
        } else {
          delete process.env.ANTHROPIC_BASE_URL
        }
        try {
          updateSettingsForSource('userSettings', {
            env: { ANTHROPIC_BASE_URL: validated.value || undefined },
          } as unknown as SettingsJson)
        } catch {
          // Best-effort settings persistence; process.env already updated.
        }
        delete process.env.CLAUDE_CODE_USE_GEMINI
        delete process.env.CLAUDE_CODE_USE_OPENAI
        onDone()
      } catch (err) {
        setOAuthStatus({
          state: 'anthropic_api_key',
          value: apiKey,
          cursorOffset: apiKey.length,
          validationError: errorMessage(err),
        })
      }
    },
    [oauthStatus, onDone],
  )

  // Handle Enter to continue on success state
  useKeybinding(
    'confirm:yes',
    () => {
      logEvent('tengu_oauth_success', { loginWithClaudeAi })
      onDone()
    },
    {
      context: 'Confirmation',
      isActive: oauthStatus.state === 'success' && mode !== 'setup-token',
    },
  )

  // Handle Enter to continue from platform setup
  useKeybinding(
    'confirm:yes',
    () => {
      setOAuthStatus({ state: 'idle' })
    },
    {
      context: 'Confirmation',
      isActive: oauthStatus.state === 'platform_setup',
    },
  )

  // Handle Enter to retry on error state
  useKeybinding(
    'confirm:yes',
    () => {
      if (oauthStatus.state === 'error' && oauthStatus.toRetry) {
        setPastedCode('')
        setCursorOffset(0)
        setOAuthStatus({
          state: 'about_to_retry',
          nextState: oauthStatus.toRetry,
        })
      }
    },
    {
      context: 'Confirmation',
      isActive: oauthStatus.state === 'error' && !!oauthStatus.toRetry,
    },
  )

  // Handle Esc from Base URL back to Anthropic API key (preserving key input)
  useKeybinding(
    'confirm:no',
    () => {
      if (oauthStatus.state === 'anthropic_base_url') {
        setOAuthStatus({
          state: 'anthropic_api_key',
          value: oauthStatus.apiKey,
          cursorOffset: oauthStatus.apiKey.length,
        })
      }
    },
    {
      context: 'Confirmation',
      isActive: oauthStatus.state === 'anthropic_base_url',
    },
  )

  // Handle Esc to go back to login options (or cancel when forced/setup-token)
  // across platform_setup, ready_to_start, waiting_for_login, anthropic_api_key,
  // and error states.
  useKeybinding('confirm:no', handleGoBackOrCancel, {
    context: 'Confirmation',
    isActive:
      oauthStatus.state === 'platform_setup' ||
      oauthStatus.state === 'ready_to_start' ||
      oauthStatus.state === 'waiting_for_login' ||
      oauthStatus.state === 'anthropic_api_key' ||
      oauthStatus.state === 'error',
  })

  // Allow pressing 'c' to copy the OAuth URL even before the paste prompt appears
  useInput(
    (input, key) => {
      if (
        oauthStatus.state === 'waiting_for_login' &&
        !showPastePrompt &&
        !key.ctrl &&
        !key.meta &&
        input.toLowerCase() === 'c'
      ) {
        triggerCopyUrl(oauthStatus.url)
      }
    },
    { isActive: oauthStatus.state === 'waiting_for_login' && !showPastePrompt },
  )

  async function handleSubmitCode(value: string, url: string) {
    try {
      // Expecting format "authorizationCode#state" from the authorization callback URL
      const [authorizationCode, state] = value.split('#')

      if (!authorizationCode || !state) {
        setOAuthStatus({
          state: 'error',
          message: 'Invalid code. Please make sure the full code was copied',
          toRetry: { state: 'waiting_for_login', url },
        })
        return
      }

      // Track which path the user is taking (manual code entry)
      logEvent('tengu_oauth_manual_entry', {})
      oauthServiceRef.current.handleManualAuthCodeInput({
        authorizationCode,
        state,
      })
    } catch (err: unknown) {
      logError(err)
      setOAuthStatus({
        state: 'error',
        message: (err as Error).message,
        toRetry: { state: 'waiting_for_login', url },
      })
    }
  }

  const startOAuth = useCallback(async () => {
    const attemptId = ++oauthAttemptRef.current
    const service = oauthServiceRef.current
    try {
      logEvent('tengu_oauth_flow_start', { loginWithClaudeAi })

      const result = await service
        .startOAuthFlow(
          async url => {
            if (attemptId !== oauthAttemptRef.current) return
            setOAuthStatus({ state: 'waiting_for_login', url })
            if (pastePromptTimerRef.current) {
              clearTimeout(pastePromptTimerRef.current)
            }
            pastePromptTimerRef.current = setTimeout(() => {
              if (attemptId === oauthAttemptRef.current) {
                setShowPastePrompt(true)
              }
              pastePromptTimerRef.current = null
            }, 3000)
          },
          {
            loginWithClaudeAi,
            inferenceOnly: mode === 'setup-token',
            expiresIn: mode === 'setup-token' ? 365 * 24 * 60 * 60 : undefined, // 1 year for setup-token
            orgUUID,
          },
        )
        .catch(err => {
          if (attemptId !== oauthAttemptRef.current) {
            throw err
          }
          const isTokenExchangeError = err.message.includes(
            'Token exchange failed',
          )
          // Enterprise TLS proxies (Zscaler et al.) intercept the token
          // exchange POST and cause cryptic SSL errors. Surface an
          // actionable hint so the user isn't stuck in a login loop.
          const sslHint = getSSLErrorHint(err)
          setOAuthStatus({
            state: 'error',
            message:
              sslHint ??
              (isTokenExchangeError
                ? 'Failed to exchange authorization code for access token. Please try again.'
                : err.message),
            toRetry:
              mode === 'setup-token'
                ? { state: 'ready_to_start' }
                : { state: 'idle' },
          })
          logEvent('tengu_oauth_token_exchange_error', {
            error: err.message,
            ssl_error: sslHint !== null,
          })
          throw err
        })

      if (attemptId !== oauthAttemptRef.current) return

      if (mode === 'setup-token') {
        // For setup-token mode, return the OAuth access token directly (it can be used as an API key)
        // Don't save to keychain - the token is displayed for manual use with CLAUDE_CODE_OAUTH_TOKEN
        setOAuthStatus({ state: 'success', token: result.accessToken })
      } else {
        await installOAuthTokens(result)

        const orgResult = await validateForceLoginOrg()
        if (orgResult.valid === false) {
          throw new Error(orgResult.message)
        }

        if (attemptId !== oauthAttemptRef.current) return
        setOAuthStatus({ state: 'success' })
        void sendNotification(
          {
            message: 'Claude Code login successful',
            notificationType: 'auth_success',
          },
          terminal,
        )
      }
    } catch (err) {
      if (attemptId !== oauthAttemptRef.current) return
      const errMsg = (err as Error).message
      const sslHint = getSSLErrorHint(err)
      setOAuthStatus({
        state: 'error',
        message: sslHint ?? errMsg,
        toRetry: {
          state: mode === 'setup-token' ? 'ready_to_start' : 'idle',
        },
      })
      logEvent('tengu_oauth_error', {
        error:
          errMsg as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        ssl_error: sslHint !== null,
      })
    }
  }, [loginWithClaudeAi, mode, orgUUID, terminal])

  const pendingOAuthStartRef = useRef(false)

  useEffect(() => {
    if (
      oauthStatus.state === 'ready_to_start' &&
      !pendingOAuthStartRef.current
    ) {
      pendingOAuthStartRef.current = true
      process.nextTick(
        (
          startOAuth: () => Promise<void>,
          pendingOAuthStartRef: React.MutableRefObject<boolean>,
        ) => {
          void startOAuth()
          pendingOAuthStartRef.current = false
        },
        startOAuth,
        pendingOAuthStartRef,
      )
    }
  }, [oauthStatus.state, startOAuth])

  // Auto-exit for setup-token mode
  useEffect(() => {
    if (mode === 'setup-token' && oauthStatus.state === 'success') {
      // Delay to ensure static content is fully rendered before exiting
      const timer = setTimeout(
        (loginWithClaudeAi, onDone) => {
          logEvent('tengu_oauth_success', { loginWithClaudeAi })
          // Don't clear terminal so the token remains visible
          onDone()
        },
        500,
        loginWithClaudeAi,
        onDone,
      )
      return () => clearTimeout(timer)
    }
  }, [mode, oauthStatus, loginWithClaudeAi, onDone])

  // Cleanup OAuth service and timers when component unmounts
  useEffect(() => {
    return () => {
      oauthAttemptRef.current += 1
      oauthServiceRef.current.cleanup()
      if (pastePromptTimerRef.current) {
        clearTimeout(pastePromptTimerRef.current)
      }
      if (urlCopiedTimerRef.current) {
        clearTimeout(urlCopiedTimerRef.current)
      }
    }
  }, [])

  return (
    <Box flexDirection="column" gap={1}>
      {oauthStatus.state === 'waiting_for_login' && showPastePrompt && (
        <Box flexDirection="column" key="urlToCopy" gap={1} paddingBottom={1}>
          <Box paddingX={1}>
            <Text dimColor>
              Browser didn&apos;t open? Use the url below to sign in{' '}
            </Text>
            {urlCopyState === 'copied' ? (
              <Text color="success">(Copied URL to clipboard)</Text>
            ) : (
              <Text dimColor>
                <KeyboardShortcutHint shortcut="c" action="copy" parens />
              </Text>
            )}
          </Box>
          <Link url={oauthStatus.url}>
            <Text dimColor>{oauthStatus.url}</Text>
          </Link>
        </Box>
      )}
      {mode === 'setup-token' &&
        oauthStatus.state === 'success' &&
        oauthStatus.token && (
          <Box key="tokenOutput" flexDirection="column" gap={1} paddingTop={1}>
            <Text color="success">
              ✓ Long-lived authentication token created successfully!
            </Text>
            <Box flexDirection="column" gap={1}>
              <Text>Your OAuth token (valid for 1 year):</Text>
              <Text color="warning">{oauthStatus.token}</Text>
              <Text dimColor>
                Store this token securely. You won&apos;t be able to see it
                again.
              </Text>
              <Text dimColor>
                Use this token by setting: export
                CLAUDE_CODE_OAUTH_TOKEN=&lt;token&gt;
              </Text>
            </Box>
          </Box>
        )}
      <Box paddingLeft={1} flexDirection="column" gap={1}>
        <OAuthStatusMessage
          oauthStatus={oauthStatus}
          mode={mode}
          canGoBack={canGoBack}
          urlCopyState={urlCopyState}
          startingMessage={startingMessage}
          forcedMethodMessage={forcedMethodMessage}
          showPastePrompt={showPastePrompt}
          pastedCode={pastedCode}
          onPastedCodeChange={handlePastedCodeChange}
          cursorOffset={cursorOffset}
          setCursorOffset={setCursorOffset}
          textInputColumns={textInputColumns}
          handleSubmitCode={handleSubmitCode}
          handleAnthropicApiKeySubmit={handleAnthropicApiKeySubmit}
          handleAnthropicBaseUrlSubmit={handleAnthropicBaseUrlSubmit}
          handleGoBackOrCancel={handleGoBackOrCancel}
          setOAuthStatus={setOAuthStatus}
          setLoginWithClaudeAi={setLoginWithClaudeAi}
          onCancel={onCancel}
        />
      </Box>
    </Box>
  )
}

type OAuthStatusMessageProps = {
  oauthStatus: OAuthStatus
  mode: 'login' | 'setup-token'
  canGoBack: boolean
  urlCopyState: UrlCopyState
  startingMessage: string | undefined
  forcedMethodMessage: string | null
  showPastePrompt: boolean
  pastedCode: string
  onPastedCodeChange: (value: string) => void
  cursorOffset: number
  setCursorOffset: (offset: number) => void
  textInputColumns: number
  handleSubmitCode: (value: string, url: string) => void
  handleAnthropicApiKeySubmit: (value: string) => void
  handleAnthropicBaseUrlSubmit: (value: string) => void
  handleGoBackOrCancel: () => void
  setOAuthStatus: React.Dispatch<React.SetStateAction<OAuthStatus>>
  setLoginWithClaudeAi: (value: boolean) => void
  onCancel?: () => void
}

function OAuthStatusMessage({
  oauthStatus,
  mode,
  canGoBack,
  urlCopyState,
  startingMessage,
  forcedMethodMessage,
  showPastePrompt,
  pastedCode,
  onPastedCodeChange,
  cursorOffset,
  setCursorOffset,
  textInputColumns,
  handleSubmitCode,
  handleAnthropicApiKeySubmit,
  handleAnthropicBaseUrlSubmit,
  handleGoBackOrCancel,
  setOAuthStatus,
  setLoginWithClaudeAi,
  onCancel,
}: OAuthStatusMessageProps): React.ReactNode {
  const escActionLabel = canGoBack ? 'Esc to go back' : 'Esc to cancel'

  switch (oauthStatus.state) {
    case 'idle':
      return (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Text bold>
            {startingMessage
              ? startingMessage
              : `Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.`}
          </Text>

          <Text>Select login method:</Text>

          <Box>
            <Select
              options={[
                {
                  label: (
                    <Text>
                      Claude account with subscription ·{' '}
                      <Text dimColor>Pro, Max, Team, or Enterprise</Text>
                      {isAnt() && (
                        <Text>
                          {'\n'}
                          <Text color="warning">[ANT-ONLY]</Text>{' '}
                          <Text dimColor>
                            Please use this option unless you need to login to a
                            special org for accessing sensitive data (e.g.
                            customer data, HIPI data) with the Console option
                          </Text>
                        </Text>
                      )}
                      {'\n'}
                    </Text>
                  ),
                  value: 'claudeai',
                },
                {
                  label: (
                    <Text>
                      Anthropic Console account ·{' '}
                      <Text dimColor>API usage billing</Text>
                      {'\n'}
                    </Text>
                  ),
                  value: 'console',
                },
                {
                  label: (
                    <Text>
                      Anthropic API key ·{' '}
                      <Text dimColor>Enter your ANTHROPIC_API_KEY</Text>
                      {'\n'}
                    </Text>
                  ),
                  value: 'anthropic_api_key',
                },
                {
                  label: (
                    <Text>
                      3rd-party platform ·{' '}
                      <Text dimColor>
                        Amazon Bedrock, Microsoft Foundry, Google Vertex AI
                      </Text>
                      {'\n'}
                    </Text>
                  ),
                  value: 'platform',
                },
              ]}
              onChange={value => {
                if (value === 'platform') {
                  logEvent('tengu_oauth_platform_selected', {})
                  setOAuthStatus({ state: 'platform_setup' })
                } else if (value === 'anthropic_api_key') {
                  setOAuthStatus({
                    state: 'anthropic_api_key',
                    value: '',
                    cursorOffset: 0,
                  })
                } else {
                  setOAuthStatus({ state: 'ready_to_start' })
                  if (value === 'claudeai') {
                    logEvent('tengu_oauth_claudeai_selected', {})
                    setLoginWithClaudeAi(true)
                  } else {
                    logEvent('tengu_oauth_console_selected', {})
                    setLoginWithClaudeAi(false)
                  }
                }
              }}
              onCancel={onCancel}
            />
          </Box>
        </Box>
      )

    case 'anthropic_api_key':
      return (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Text color="permission">Enter Anthropic API key</Text>
          <Text dimColor>
            Enter your ANTHROPIC_API_KEY. It will be saved securely and will not
            be printed.
          </Text>
          {oauthStatus.validationError ? (
            <Text color="error">{oauthStatus.validationError}</Text>
          ) : null}
          <Box flexDirection="column">
            <Text bold>ANTHROPIC_API_KEY:</Text>
            <Box
              borderStyle="round"
              borderColor="permission"
              paddingX={1}
              marginTop={0}
            >
              <TextInput
                showCursor
                placeholder="Paste your Anthropic API key (sk-ant-…)…"
                value={oauthStatus.value}
                onChange={value =>
                  setOAuthStatus(current =>
                    current.state === 'anthropic_api_key'
                      ? { ...current, value, validationError: undefined }
                      : current,
                  )
                }
                onSubmit={handleAnthropicApiKeySubmit}
                cursorOffset={oauthStatus.cursorOffset}
                onChangeCursorOffset={cursorOffset =>
                  setOAuthStatus(current =>
                    current.state === 'anthropic_api_key'
                      ? { ...current, cursorOffset }
                      : current,
                  )
                }
                columns={Math.max(20, Math.min(76, textInputColumns))}
                mask="*"
                disableEscapeDoublePress
                onExit={handleGoBackOrCancel}
              />
            </Box>
          </Box>
          <Text dimColor>Enter to continue · {escActionLabel}</Text>
        </Box>
      )

    case 'anthropic_base_url':
      return (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Text color="permission">Configure Anthropic Base URL</Text>
          <Text dimColor>
            Press Enter to use the default Anthropic API (
            https://api.anthropic.com), or enter a custom ANTHROPIC_BASE_URL.
          </Text>
          {oauthStatus.validationError ? (
            <Text color="error">{oauthStatus.validationError}</Text>
          ) : null}
          <Box flexDirection="column">
            <Text bold>ANTHROPIC_BASE_URL:</Text>
            <Box
              borderStyle="round"
              borderColor="permission"
              paddingX={1}
              marginTop={0}
            >
              <TextInput
                showCursor
                placeholder="https://api.anthropic.com"
                value={oauthStatus.value}
                onChange={value =>
                  setOAuthStatus(current =>
                    current.state === 'anthropic_base_url'
                      ? { ...current, value, validationError: undefined }
                      : current,
                  )
                }
                onSubmit={handleAnthropicBaseUrlSubmit}
                cursorOffset={oauthStatus.cursorOffset}
                onChangeCursorOffset={cursorOffset =>
                  setOAuthStatus(current =>
                    current.state === 'anthropic_base_url'
                      ? { ...current, cursorOffset }
                      : current,
                  )
                }
                columns={Math.max(20, Math.min(76, textInputColumns))}
                disableEscapeDoublePress
                onExit={handleGoBackOrCancel}
              />
            </Box>
          </Box>
          <Text dimColor>Enter to save · Esc to go back</Text>
        </Box>
      )

    case 'saving_api_key':
      return <Text color="permission">Saving Anthropic API key…</Text>

    case 'platform_setup':
      return (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Text bold>Using 3rd-party platforms</Text>

          <Box flexDirection="column" gap={1}>
            <Text>
              Claude Code supports Amazon Bedrock, Microsoft Foundry, and Vertex
              AI. Set the required environment variables, then restart Claude
              Code.
            </Text>

            <Text>
              If you are part of an enterprise organization, contact your
              administrator for setup instructions.
            </Text>

            <Box flexDirection="column" marginTop={1}>
              <Text bold>Documentation:</Text>
              <Text>
                · Amazon Bedrock:{' '}
                <Link url="https://code.claude.com/docs/en/amazon-bedrock">
                  https://code.claude.com/docs/en/amazon-bedrock
                </Link>
              </Text>
              <Text>
                · Microsoft Foundry:{' '}
                <Link url="https://code.claude.com/docs/en/microsoft-foundry">
                  https://code.claude.com/docs/en/microsoft-foundry
                </Link>
              </Text>
              <Text>
                · Vertex AI:{' '}
                <Link url="https://code.claude.com/docs/en/google-vertex-ai">
                  https://code.claude.com/docs/en/google-vertex-ai
                </Link>
              </Text>
            </Box>

            <Box marginTop={1}>
              <Text dimColor>
                Press <Text bold>Enter</Text> or <Text bold>Esc</Text> to go
                back to login options.
              </Text>
            </Box>
          </Box>
        </Box>
      )

    case 'ready_to_start':
      return (
        <Box flexDirection="column" gap={1}>
          {forcedMethodMessage && (
            <Box>
              <Text dimColor>{forcedMethodMessage}</Text>
            </Box>
          )}
          <Box>
            <Spinner />
            <Text>Starting login…</Text>
          </Box>
          <Text dimColor>{escActionLabel}</Text>
        </Box>
      )

    case 'waiting_for_login':
      return (
        <Box flexDirection="column" gap={1}>
          {forcedMethodMessage && (
            <Box>
              <Text dimColor>{forcedMethodMessage}</Text>
            </Box>
          )}

          {!showPastePrompt && (
            <Box>
              <Spinner />
              <Text>Opening browser to sign in…</Text>
            </Box>
          )}

          {showPastePrompt && (
            <Box>
              <Text>{PASTE_HERE_MSG}</Text>
              <TextInput
                value={pastedCode}
                onChange={onPastedCodeChange}
                onSubmit={(value: string) =>
                  handleSubmitCode(value, oauthStatus.url)
                }
                cursorOffset={cursorOffset}
                onChangeCursorOffset={setCursorOffset}
                columns={textInputColumns}
                mask="*"
                disableEscapeDoublePress
                onExit={handleGoBackOrCancel}
              />
            </Box>
          )}

          {urlCopyState === 'copied' && (
            <Text color="success">✓ Copied URL to clipboard</Text>
          )}
          {urlCopyState === 'failed' && (
            <Text color="warning">
              Could not copy URL to clipboard — copy the URL above manually.
            </Text>
          )}

          <Text dimColor>
            c to copy URL · {escActionLabel}
          </Text>
        </Box>
      )

    case 'creating_api_key':
      return (
        <Box flexDirection="column" gap={1}>
          <Box>
            <Spinner />
            <Text>Creating API key for Claude Code…</Text>
          </Box>
        </Box>
      )

    case 'about_to_retry':
      return (
        <Box flexDirection="column" gap={1}>
          <Text color="permission">Retrying…</Text>
        </Box>
      )

    case 'success':
      return (
        <Box flexDirection="column">
          {mode === 'setup-token' && oauthStatus.token ? null : (
            <>
              {getOauthAccountInfo()?.emailAddress ? (
                <Text dimColor>
                  Logged in as{' '}
                  <Text>{getOauthAccountInfo()?.emailAddress}</Text>
                </Text>
              ) : null}
              <Text color="success">
                Login successful. Press <Text bold>Enter</Text> to continue…
              </Text>
            </>
          )}
        </Box>
      )

    case 'error':
      return (
        <Box flexDirection="column" gap={1}>
          <Text color="error">OAuth error: {oauthStatus.message}</Text>

          <Box marginTop={1}>
            <Text dimColor>
              {oauthStatus.toRetry ? (
                <>
                  <Text color="permission">
                    Press <Text bold>Enter</Text> to retry
                  </Text>
                  {' · '}
                </>
              ) : null}
              {escActionLabel}
            </Text>
          </Box>
        </Box>
      )

    default:
      return null
  }
}
