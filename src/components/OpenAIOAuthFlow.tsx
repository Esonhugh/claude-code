import * as React from 'react'
import { useTerminalSize } from '../hooks/useTerminalSize.js'
import { Box, Text, useInput } from '../ink.js'
import { copyOpenAIAuthUrlToClipboard } from '../services/openai-oauth/clipboard.js'
import {
  loginOpenAIWithDeviceCode,
  loginOpenAIWithOAuth,
} from '../services/openai-oauth/index.js'
import { saveOpenAIApiKey } from '../services/openai-oauth/storage.js'
import {
  getChatGPTOAuthInfo,
  getOpenAIApiKey,
  getOpenAIAuthInfo,
  isValidApiKey,
  validateHttpBaseUrl,
} from '../utils/auth.js'
import { errorMessage } from '../utils/errors.js'
import { updateSettingsForSource } from '../utils/settings/settings.js'
import type { SettingsJson } from '../utils/settings/types.js'
import { Select } from './CustomSelect/select.js'
import TextInput from './TextInput.js'

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'

type LoginMethod = 'api_key' | 'oauth' | 'device_code' | 'exit'

export function createOpenAIAuthFlowCancellation(): {
  cancel: () => void
  isCancelled: () => boolean
} {
  let cancelled = false
  return {
    cancel: () => {
      cancelled = true
    },
    isCancelled: () => cancelled,
  }
}

type OpenAIAuthStatus =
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
  | { state: 'saving_api_key' }
  | {
      state: 'waiting'
      authUrl: string | null
      clipboard: 'pending' | 'copied' | 'failed'
    }
  | {
      state: 'device_code_waiting'
      verificationUrl: string | null
      userCode: string | null
    }
  | { state: 'done'; message: string }
  | { state: 'error'; message: string }

function clearOpenAIProcessEnvCredentials(): void {
  delete process.env.OPENAI_API_KEY
  delete process.env.OPENAI_AUTH_TOKEN
  getOpenAIAuthInfo.cache.clear?.()
  getChatGPTOAuthInfo.cache.clear?.()
  getOpenAIApiKey.cache.clear?.()
}

export function OpenAIOAuthFlow(props: {
  onDone: () => void
  onExit?: () => void
  onError?: (error: Error) => void
}): React.ReactNode {
  const onDoneRef = React.useRef(props.onDone)
  const onExitRef = React.useRef(props.onExit)
  const onErrorRef = React.useRef(props.onError)
  const currentOAuthCancellationRef = React.useRef<ReturnType<
    typeof createOpenAIAuthFlowCancellation
  > | null>(null)
  const currentDeviceCodeAbortRef = React.useRef<AbortController | null>(null)
  const [status, setStatus] = React.useState<OpenAIAuthStatus>({ state: 'choose' })

  React.useEffect(() => {
    onDoneRef.current = props.onDone
    onExitRef.current = props.onExit
    onErrorRef.current = props.onError
  }, [props.onDone, props.onExit, props.onError])

  React.useEffect(() => {
    return () => {
      currentOAuthCancellationRef.current?.cancel()
      currentDeviceCodeAbortRef.current?.abort()
    }
  }, [])

  const handleExit = React.useCallback(() => {
    currentOAuthCancellationRef.current?.cancel()
    currentOAuthCancellationRef.current = null
    currentDeviceCodeAbortRef.current?.abort()
    currentDeviceCodeAbortRef.current = null
    if (onExitRef.current) {
      onExitRef.current()
    } else {
      onDoneRef.current()
    }
  }, [])

  const handleBackToChoose = React.useCallback(() => {
    currentOAuthCancellationRef.current?.cancel()
    currentOAuthCancellationRef.current = null
    currentDeviceCodeAbortRef.current?.abort()
    currentDeviceCodeAbortRef.current = null
    setStatus({ state: 'choose' })
  }, [])

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      handleExit()
      return
    }
    if (key.escape) {
      if (status.state === 'base_url') {
        setStatus({
          state: 'api_key',
          value: status.apiKey,
          cursorOffset: status.apiKey.length,
        })
      } else if (
        status.state === 'api_key' ||
        status.state === 'waiting' ||
        status.state === 'device_code_waiting' ||
        status.state === 'error'
      ) {
        handleBackToChoose()
      } else {
        handleExit()
      }
      return
    }
    if (
      status.state === 'waiting' &&
      status.authUrl &&
      !key.ctrl &&
      !key.meta &&
      input.toLowerCase() === 'c'
    ) {
      const url = status.authUrl
      setStatus({ state: 'waiting', authUrl: url, clipboard: 'pending' })
      void copyOpenAIAuthUrlToClipboard(url).then(copied => {
        setStatus(current =>
          current.state === 'waiting' && current.authUrl === url
            ? { ...current, clipboard: copied ? 'copied' : 'failed' }
            : current,
        )
      })
    }
  })

  const startOAuth = React.useCallback(() => {
    currentOAuthCancellationRef.current?.cancel()
    const cancellation = createOpenAIAuthFlowCancellation()
    currentOAuthCancellationRef.current = cancellation
    setStatus({ state: 'waiting', authUrl: null, clipboard: 'pending' })

    void loginOpenAIWithOAuth({
      onAuthUrl: url => {
        if (cancellation.isCancelled()) return
        setStatus({ state: 'waiting', authUrl: url, clipboard: 'pending' })
        void copyOpenAIAuthUrlToClipboard(url).then(copied => {
          if (!cancellation.isCancelled()) {
            setStatus({
              state: 'waiting',
              authUrl: url,
              clipboard: copied ? 'copied' : 'failed',
            })
          }
        })
      },
    })
      .then(authPath => {
        if (cancellation.isCancelled()) return
        clearOpenAIProcessEnvCredentials()
        setStatus({ state: 'done', message: `OpenAI login saved to ${authPath}` })
        onDoneRef.current()
      })
      .catch(error => {
        if (cancellation.isCancelled()) return
        const err = error instanceof Error ? error : new Error(errorMessage(error))
        setStatus({ state: 'error', message: errorMessage(err) })
        onErrorRef.current?.(err)
      })

  }, [])

  const startDeviceCode = React.useCallback(() => {
    currentOAuthCancellationRef.current?.cancel()
    currentDeviceCodeAbortRef.current?.abort()
    const abortController = new AbortController()
    currentDeviceCodeAbortRef.current = abortController
    setStatus({
      state: 'device_code_waiting',
      verificationUrl: null,
      userCode: null,
    })

    void loginOpenAIWithDeviceCode({
      signal: abortController.signal,
      onDeviceCode: deviceCode => {
        if (abortController.signal.aborted) return
        setStatus({
          state: 'device_code_waiting',
          verificationUrl: deviceCode.verificationUrl,
          userCode: deviceCode.userCode,
        })
      },
    })
      .then(authPath => {
        if (abortController.signal.aborted) return
        currentDeviceCodeAbortRef.current = null
        clearOpenAIProcessEnvCredentials()
        setStatus({ state: 'done', message: `OpenAI login saved to ${authPath}` })
        onDoneRef.current()
      })
      .catch(error => {
        if (abortController.signal.aborted) return
        currentDeviceCodeAbortRef.current = null
        const err = error instanceof Error ? error : new Error(errorMessage(error))
        setStatus({ state: 'error', message: errorMessage(err) })
        onErrorRef.current?.(err)
      })
  }, [])

  const handleMethod = React.useCallback(
    (method: LoginMethod) => {
      switch (method) {
        case 'api_key':
          setStatus({ state: 'api_key', value: '', cursorOffset: 0 })
          break
        case 'oauth':
          startOAuth()
          break
        case 'device_code':
          startDeviceCode()
          break
        case 'exit':
          handleExit()
          break
      }
    },
    [handleExit, startDeviceCode, startOAuth],
  )

  const handleApiKeySubmit = React.useCallback((value: string) => {
    const apiKey = value.trim()
    if (!apiKey) {
      setStatus({
        state: 'api_key',
        value: '',
        cursorOffset: 0,
        validationError: 'OpenAI API key cannot be empty',
      })
      return
    }
    if (!isValidApiKey(apiKey)) {
      setStatus({
        state: 'api_key',
        value,
        cursorOffset: value.length,
        validationError:
          'Invalid API key format. API key must contain only alphanumeric characters and ._~:+/=-.',
      })
      return
    }
    const defaultUrl = (process.env.OPENAI_BASE_URL ?? '').trim()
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
      const validated = validateHttpBaseUrl(value, 'OPENAI_BASE_URL')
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

      setStatus({ state: 'saving_api_key' })
      try {
        const authPath = await saveOpenAIApiKey(apiKey)
        clearOpenAIProcessEnvCredentials()
        if (validated.value) {
          process.env.OPENAI_BASE_URL = validated.value
        } else {
          delete process.env.OPENAI_BASE_URL
        }
        try {
          updateSettingsForSource('userSettings', {
            env: { OPENAI_BASE_URL: validated.value || undefined },
          } as unknown as SettingsJson)
        } catch {
          // Best-effort settings persistence; process.env already updated.
        }
        setStatus({ state: 'done', message: `OpenAI API key saved to ${authPath}` })
        onDoneRef.current()
      } catch (error) {
        const err = error instanceof Error ? error : new Error(errorMessage(error))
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
          <Text color="permission">Sign in to use OpenAI</Text>
          <Text dimColor>Choose how Claude Code should authenticate with OpenAI.</Text>
          <Select<LoginMethod>
            options={[
              {
                label: (
                  <Text>
                    Use API key ·{' '}
                    <Text dimColor>
                      Paste an OpenAI API key and save it to ~/.codex/auth.json
                    </Text>
                    {'\n'}
                  </Text>
                ),
                value: 'api_key',
              },
              {
                label: (
                  <Text>
                    Sign in with OAuth ·{' '}
                    <Text dimColor>
                      Open the browser and complete ChatGPT login
                    </Text>
                    {'\n'}
                  </Text>
                ),
                value: 'oauth',
              },
              {
                label: (
                  <Text>
                    Sign in with device code ·{' '}
                    <Text dimColor>
                      Open a verification URL anywhere and enter a one-time code
                    </Text>
                    {'\n'}
                  </Text>
                ),
                value: 'device_code',
              },
              {
                label: (
                  <Text>
                    Exit · <Text dimColor>Cancel OpenAI login</Text>
                    {'\n'}
                  </Text>
                ),
                value: 'exit',
              },
            ]}
            onChange={handleMethod}
            onCancel={handleExit}
          />
          <Text dimColor>↑/↓ to select · Enter to confirm · Esc to cancel</Text>
        </>
      ) : null}

      {status.state === 'api_key' ? (
        <>
          <Text color="permission">Enter OpenAI API key</Text>
          <Text dimColor>The key will be saved to ~/.codex/auth.json and will not be printed.</Text>
          {status.validationError ? (
            <Text color="error">{status.validationError}</Text>
          ) : null}
          <Box flexDirection="column">
            <Text bold>OPENAI_API_KEY:</Text>
            <Box
              borderStyle="round"
              borderColor="permission"
              paddingX={1}
              marginTop={0}
            >
              <TextInput
                showCursor
                placeholder="Paste your OpenAI API key (sk-…)…"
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
                onExit={handleBackToChoose}
              />
            </Box>
          </Box>
          <Text dimColor>Enter to continue · Esc to go back · Ctrl+C to cancel</Text>
        </>
      ) : null}

      {status.state === 'base_url' ? (
        <>
          <Text color="permission">Configure OpenAI Base URL</Text>
          <Text dimColor>
            Press Enter to use the default OpenAI API ({DEFAULT_OPENAI_BASE_URL}), or enter a custom OPENAI_BASE_URL.
          </Text>
          {status.validationError ? (
            <Text color="error">{status.validationError}</Text>
          ) : null}
          <Box flexDirection="column">
            <Text bold>OPENAI_BASE_URL:</Text>
            <Box
              borderStyle="round"
              borderColor="permission"
              paddingX={1}
              marginTop={0}
            >
              <TextInput
                showCursor
                placeholder={DEFAULT_OPENAI_BASE_URL}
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
                onExit={handleBackToChoose}
              />
            </Box>
          </Box>
          <Text dimColor>Enter to save · Esc to go back · Ctrl+C to cancel</Text>
        </>
      ) : null}

      {status.state === 'saving_api_key' ? (
        <Text color="permission">Saving OpenAI API key...</Text>
      ) : null}

      {status.state === 'waiting' ? (
        <>
          <Text color="permission">Opening browser for OpenAI login...</Text>
          <Text dimColor>Complete the OpenAI login in your browser to continue.</Text>
          <Text>Open this URL:</Text>
          {status.authUrl ? <Text>{status.authUrl}</Text> : null}
          {status.clipboard === 'pending' ? (
            <Text dimColor>Copying login URL to clipboard...</Text>
          ) : null}
          {status.clipboard === 'copied' ? (
            <Text color="success">✓ Copied URL to clipboard.</Text>
          ) : null}
          {status.clipboard === 'failed' ? (
            <Text dimColor>Could not copy URL to clipboard. Copy the URL above manually.</Text>
          ) : null}
          <Text dimColor>
            {status.authUrl ? 'c to copy URL · ' : ''}Esc to go back · Ctrl+C to cancel
          </Text>
        </>
      ) : null}

      {status.state === 'device_code_waiting' ? (
        <>
          <Text color="permission">Sign in with OpenAI device code</Text>
          <Text dimColor>Open this URL in your browser and enter the code below.</Text>
          <Text>Verification URL:</Text>
          {status.verificationUrl ? <Text>{status.verificationUrl}</Text> : null}
          <Text>Enter this one-time code:</Text>
          {status.userCode ? <Text color="permission">{status.userCode}</Text> : null}
          <Text dimColor>Never share this code. It expires after 15 minutes.</Text>
          <Text dimColor>Esc to go back · Ctrl+C to cancel</Text>
        </>
      ) : null}

      {status.state === 'done' ? <Text color="success">{status.message}</Text> : null}

      {status.state === 'error' ? (
        <>
          <Text color="error">{status.message}</Text>
          <Text dimColor>Esc to go back · Ctrl+C to cancel</Text>
        </>
      ) : null}
    </Box>
  )
}
