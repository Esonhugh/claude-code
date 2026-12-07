import * as React from 'react'
import { useTerminalSize } from '../hooks/useTerminalSize.js'
import { Box, Text, useInput } from '../ink.js'
import { saveGeminiAuth } from '../services/gemini-auth/storage.js'
import {
  DEFAULT_GEMINI_BASE_URL,
  getGeminiAuthInfo,
  getGeminiBaseUrl,
} from '../utils/auth.js'
import { errorMessage } from '../utils/errors.js'
import { Select } from './CustomSelect/select.js'
import TextInput from './TextInput.js'

export type GeminiAuthMethod = 'api_key' | 'oauth'

/**
 * Extension point for future Google Gemini OAuth support.
 * Keep disabled until the Gemini OAuth flow is wired up so the choose menu
 * shows only API key and Exit.
 */
export const ENABLE_GEMINI_OAUTH = false

export type GeminiAuthMethodOption = {
  value: GeminiAuthMethod
  label: string
  description: string
  enabled: boolean
}

const ALL_GEMINI_AUTH_METHODS: readonly GeminiAuthMethodOption[] = [
  {
    value: 'api_key',
    label: 'Use API key',
    description: 'Paste a Gemini API key and save it to ~/.gemini/auth.json',
    enabled: true,
  },
  {
    value: 'oauth',
    label: 'Sign in with Google OAuth',
    description: 'Open the browser and sign in with your Google account',
    enabled: ENABLE_GEMINI_OAUTH,
  },
]

export function getEnabledGeminiAuthMethods(): GeminiAuthMethodOption[] {
  return ALL_GEMINI_AUTH_METHODS.filter(method => method.enabled)
}

export function validateGeminiBaseUrl(raw: string):
  | { ok: true; value: string }
  | { ok: false; error: string } {
  const trimmed = raw.trim()
  const candidate = trimmed || DEFAULT_GEMINI_BASE_URL
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        ok: false,
        error: 'GEMINI_BASE_URL must start with http:// or https://',
      }
    }
    return { ok: true, value: candidate.replace(/\/+$/, '') }
  } catch {
    return {
      ok: false,
      error: 'Invalid GEMINI_BASE_URL: enter a valid http:// or https:// URL',
    }
  }
}

type GeminiMethodChoice = GeminiAuthMethod | 'exit'

type GeminiAuthStatus =
  | { state: 'choose' }
  | {
      state: 'api_key'
      value: string
      cursorOffset: number
      validationError?: string
    }
  | {
      state: 'base_url'
      apiKey: string
      value: string
      cursorOffset: number
      validationError?: string
    }
  | {
      state: 'oauth_waiting'
      authUrl: string | null
    }
  | { state: 'saving' }
  | { state: 'done'; message: string }
  | { state: 'error'; message: string }

export function GeminiAuthFlow(props: {
  onDone: () => void
  onExit?: () => void
  onError?: (error: Error) => void
  /** Action label shown next to Esc on the entry step (default: "cancel"). */
  cancelLabel?: string
}): React.ReactNode {
  const onDoneRef = React.useRef(props.onDone)
  const onExitRef = React.useRef(props.onExit)
  const onErrorRef = React.useRef(props.onError)
  const enabledMethods = React.useMemo(() => getEnabledGeminiAuthMethods(), [])
  const existingAuth = React.useMemo(() => getGeminiAuthInfo(), [])
  const cancelLabel = props.cancelLabel ?? 'cancel'
  const [status, setStatus] = React.useState<GeminiAuthStatus>({
    state: 'choose',
  })

  React.useEffect(() => {
    onDoneRef.current = props.onDone
    onExitRef.current = props.onExit
    onErrorRef.current = props.onError
  }, [props.onDone, props.onExit, props.onError])

  const handleExit = React.useCallback(() => {
    if (onExitRef.current) {
      onExitRef.current()
    } else {
      onDoneRef.current()
    }
  }, [])

  const handleEscape = React.useCallback(() => {
    if (status.state === 'base_url') {
      setStatus({
        state: 'api_key',
        value: status.apiKey,
        cursorOffset: status.apiKey.length,
      })
      return
    }
    if (status.state === 'api_key' || status.state === 'oauth_waiting') {
      setStatus({ state: 'choose' })
      return
    }
    handleExit()
  }, [handleExit, status])

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      handleExit()
      return
    }
    if (key.escape && status.state !== 'choose') {
      handleEscape()
    }
  })

  const handleMethod = React.useCallback(
    (method: GeminiMethodChoice) => {
      switch (method) {
        case 'api_key':
          setStatus({ state: 'api_key', value: '', cursorOffset: 0 })
          break
        case 'oauth':
          // Reserved for future Gemini OAuth implementation.
          setStatus({
            state: 'error',
            message: 'Google Gemini OAuth is not yet enabled.',
          })
          break
        case 'exit':
          handleExit()
          break
      }
    },
    [handleExit],
  )

  const handleApiKeySubmit = React.useCallback((value: string) => {
    const apiKey = value.trim()
    if (!apiKey) {
      setStatus({
        state: 'api_key',
        value: '',
        cursorOffset: 0,
        validationError: 'Gemini API key cannot be empty',
      })
      return
    }
    const defaultUrl = getGeminiBaseUrl() || DEFAULT_GEMINI_BASE_URL
    setStatus({
      state: 'base_url',
      apiKey,
      value: defaultUrl,
      cursorOffset: defaultUrl.length,
    })
  }, [])

  const handleBaseUrlSubmit = React.useCallback(
    async (value: string) => {
      if (status.state !== 'base_url') return
      const apiKey = status.apiKey
      const validated = validateGeminiBaseUrl(value)
      if ('error' in validated) {
        setStatus({
          state: 'base_url',
          apiKey,
          value,
          cursorOffset: value.length,
          validationError: validated.error,
        })
        return
      }

      setStatus({ state: 'saving' })
      try {
        const authPath = await saveGeminiAuth({
          apiKey,
          baseUrl: validated.value,
        })
        setStatus({
          state: 'done',
          message: `Gemini configuration saved to ${authPath} (${validated.value})`,
        })
        onDoneRef.current()
      } catch (error) {
        const err =
          error instanceof Error ? error : new Error(errorMessage(error))
        setStatus({ state: 'error', message: errorMessage(err) })
        onErrorRef.current?.(err)
      }
    },
    [status],
  )

  const { columns: terminalColumns } = useTerminalSize()
  const inputColumns = Math.max(20, Math.min(76, terminalColumns - 10))

  return (
    <Box flexDirection="column" gap={1}>
      {status.state === 'choose' ? (
        <>
          <Text color="permission">Sign in to use Google Gemini</Text>
          <Text dimColor>
            Choose how Claude Code should authenticate with Google Gemini.
          </Text>
          <Select<GeminiMethodChoice>
            options={[
              ...enabledMethods.map(method => ({
                label: (
                  <Text>
                    {method.label} · <Text dimColor>{method.description}</Text>
                    {'\n'}
                  </Text>
                ),
                value: method.value as GeminiMethodChoice,
              })),
              {
                label: (
                  <Text>
                    Exit · <Text dimColor>Cancel Gemini login</Text>
                    {'\n'}
                  </Text>
                ),
                value: 'exit' as const,
              },
            ]}
            onChange={handleMethod}
            onCancel={handleExit}
          />
          <Text dimColor>
            ↑/↓ to select · Enter to confirm · Esc to {cancelLabel}
          </Text>
        </>
      ) : null}

      {status.state === 'api_key' ? (
        <>
          <Text color="permission">Configure Google Gemini API Key</Text>
          <Text dimColor>
            Enter your GEMINI_API_KEY. It will be saved to ~/.gemini/auth.json
            (mode 0600) and will not be printed.
          </Text>
          {existingAuth ? (
            <Text dimColor>
              Currently configured via{' '}
              {existingAuth.source === 'env'
                ? 'GEMINI_API_KEY environment variable'
                : '~/.gemini/auth.json'}{' '}
              ({existingAuth.baseUrl}).
            </Text>
          ) : null}
          {status.validationError ? (
            <Text color="error">{status.validationError}</Text>
          ) : null}
          <Box flexDirection="column">
            <Text bold>GEMINI_API_KEY:</Text>
            <Box
              borderStyle="round"
              borderColor="permission"
              paddingX={1}
              marginTop={0}
            >
              <TextInput
                showCursor
                placeholder="Paste your Gemini API key (AIza…)…"
                value={status.value}
                onChange={value =>
                  setStatus(current =>
                    current.state === 'api_key'
                      ? { ...current, value, validationError: undefined }
                      : current,
                  )
                }
                onSubmit={handleApiKeySubmit}
                cursorOffset={status.cursorOffset}
                onChangeCursorOffset={cursorOffset =>
                  setStatus(current =>
                    current.state === 'api_key'
                      ? { ...current, cursorOffset }
                      : current,
                  )
                }
                columns={inputColumns}
                mask="*"
                disableEscapeDoublePress
                onExit={handleEscape}
              />
            </Box>
          </Box>
          <Text dimColor>
            Enter to continue · Esc to go back · Ctrl+C to cancel
          </Text>
        </>
      ) : null}

      {status.state === 'base_url' ? (
        <>
          <Text color="permission">Configure Gemini Base URL</Text>
          <Text dimColor>
            Press Enter to use the default Google Gemini API (
            {DEFAULT_GEMINI_BASE_URL}), or enter a custom GEMINI_BASE_URL.
          </Text>
          {status.validationError ? (
            <Text color="error">{status.validationError}</Text>
          ) : null}
          <Box flexDirection="column">
            <Text bold>GEMINI_BASE_URL:</Text>
            <Box
              borderStyle="round"
              borderColor="permission"
              paddingX={1}
              marginTop={0}
            >
              <TextInput
                showCursor
                placeholder={DEFAULT_GEMINI_BASE_URL}
                value={status.value}
                onChange={value =>
                  setStatus(current =>
                    current.state === 'base_url'
                      ? { ...current, value, validationError: undefined }
                      : current,
                  )
                }
                onSubmit={handleBaseUrlSubmit}
                cursorOffset={status.cursorOffset}
                onChangeCursorOffset={cursorOffset =>
                  setStatus(current =>
                    current.state === 'base_url'
                      ? { ...current, cursorOffset }
                      : current,
                  )
                }
                columns={inputColumns}
                disableEscapeDoublePress
                onExit={handleEscape}
              />
            </Box>
          </Box>
          <Text dimColor>
            Enter to save · Esc to go back · Ctrl+C to cancel
          </Text>
        </>
      ) : null}

      {status.state === 'saving' ? (
        <Text color="permission">Saving Gemini configuration...</Text>
      ) : null}

      {status.state === 'done' ? (
        <Text color="success">{status.message}</Text>
      ) : null}

      {status.state === 'error' ? (
        <>
          <Text color="error">{status.message}</Text>
          <Text dimColor>
            Esc to {cancelLabel} · Ctrl+C to exit, or run /login again.
          </Text>
        </>
      ) : null}
    </Box>
  )
}
