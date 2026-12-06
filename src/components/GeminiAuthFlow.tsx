import * as React from 'react'
import { Box, Text, useInput } from '../ink.js'
import { saveGeminiAuth } from '../services/gemini-auth/storage.js'
import { DEFAULT_GEMINI_BASE_URL, getGeminiBaseUrl } from '../utils/auth.js'
import { errorMessage } from '../utils/errors.js'
import TextInput from './TextInput.js'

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

type GeminiAuthStatus =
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
  | { state: 'saving' }
  | { state: 'done'; message: string }
  | { state: 'error'; message: string }

export function GeminiAuthFlow(props: {
  onDone: () => void
  onExit?: () => void
  onError?: (error: Error) => void
}): React.ReactNode {
  const onDoneRef = React.useRef(props.onDone)
  const onExitRef = React.useRef(props.onExit)
  const onErrorRef = React.useRef(props.onError)
  const [status, setStatus] = React.useState<GeminiAuthStatus>({
    state: 'api_key',
    value: '',
    cursorOffset: 0,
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

  useInput((input, key) => {
    if ((key.ctrl && input === 'c') || key.escape) {
      handleExit()
    }
  })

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

  return (
    <Box flexDirection="column" gap={1}>
      {status.state === 'api_key' ? (
        <>
          <Text color="permission">Configure Gemini API</Text>
          <Text dimColor>
            Enter your GEMINI_API_KEY. It will be saved to ~/.gemini/auth.json
            (mode 0600) and will not be printed.
          </Text>
          {status.validationError ? (
            <Text color="error">{status.validationError}</Text>
          ) : null}
          <Box>
            <Text>GEMINI_API_KEY: </Text>
            <TextInput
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
              columns={80}
              mask="*"
              onExit={handleExit}
            />
          </Box>
          <Text dimColor>Press Enter to continue, Esc or Ctrl+C to cancel.</Text>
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
          <Box>
            <Text>GEMINI_BASE_URL: </Text>
            <TextInput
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
              columns={80}
              onExit={handleExit}
            />
          </Box>
          <Text dimColor>Press Enter to save, Esc or Ctrl+C to cancel.</Text>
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
            Press Esc or Ctrl+C to exit, or run /login again.
          </Text>
        </>
      ) : null}
    </Box>
  )
}
