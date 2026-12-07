import * as React from 'react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { useExitOnCtrlCDWithKeybindings } from 'src/hooks/useExitOnCtrlCDWithKeybindings.js'
import { useSearchInput } from 'src/hooks/useSearchInput.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from 'src/services/analytics/index.js'
import {
  FAST_MODE_MODEL_DISPLAY,
  isFastModeAvailable,
  isFastModeCooldown,
  isFastModeEnabled,
} from 'src/utils/fastMode.js'
import { Box, Text, useInput, useTerminalFocus } from '../ink.js'
import { useKeybindings } from '../keybindings/useKeybinding.js'
import { useAppState, useSetAppState } from '../state/AppState.js'
import {
  convertEffortValueToLevel,
  type EffortLevel,
  getDefaultEffortForModel,
  getEffortForModel,
  getInitialEffortSetting,
  modelSupportsEffort,
  modelSupportsMaxEffort,
  getSavedEffort,
  resolvePickerEffortPersistence,
  savedEffortPatch,
  toPersistableEffort,
} from '../utils/effort.js'
import {
  getDefaultMainLoopModel,
  type ModelSetting,
  modelDisplayString,
  parseUserSpecifiedModel,
} from '../utils/model/model.js'
import {
  getModelOptions,
  resolveServedModelAliasForPersistence,
  type ModelOption,
} from '../utils/model/modelOptions.js'
import { getAPIProvider } from '../utils/model/providers.js'
import { capitalize, plural } from '../utils/stringUtils.js'
import {
  getSettingsForSource,
  updateSettingsForSource,
} from '../utils/settings/settings.js'
import { ConfigurableShortcutHint } from './ConfigurableShortcutHint.js'
import { Select } from './CustomSelect/index.js'
import { Byline } from './design-system/Byline.js'
import { KeyboardShortcutHint } from './design-system/KeyboardShortcutHint.js'
import { Pane } from './design-system/Pane.js'
import { effortLevelToSymbol } from './EffortIndicator.js'
import { SearchBox } from './SearchBox.js'

export type Props = {
  initial: string | null
  sessionModel?: ModelSetting
  onSelect: (model: string | null, effort: EffortLevel | undefined) => void
  /** "s" picks the focused model for this session only (2.1.311). */
  onSelectForSession?: (
    model: string | null,
    effort: EffortLevel | undefined,
  ) => void
  onCancel?: () => void
  isStandaloneCommand?: boolean
  showFastModeNotice?: boolean
  /** Overrides the dim header line below "Select model". */
  headerText?: string
  /**
   * When true, skip writing effortLevel to userSettings on selection.
   * Used by the assistant installer wizard where the model choice is
   * project-scoped (written to the assistant's .claude/settings.json via
   * install.ts) and should not leak to the user's global ~/.claude/settings.
   */
  skipSettingsWrite?: boolean
}

const NO_PREFERENCE = '__NO_PREFERENCE__'

export function ModelPicker({
  initial,
  sessionModel,
  onSelect,
  onSelectForSession,
  onCancel,
  isStandaloneCommand,
  showFastModeNotice,
  headerText,
  skipSettingsWrite,
}: Props): React.ReactNode {
  const setAppState = useSetAppState()
  const exitState = useExitOnCtrlCDWithKeybindings()
  const isTerminalFocused = useTerminalFocus()
  const maxVisible = 10

  const [isSearchMode, setIsSearchMode] = useState(false)
  const isSearchModeRef = useRef(false)
  isSearchModeRef.current = isSearchMode
  const filteredCountRef = useRef(0)
  const searchQueryRef = useRef('')
  const handleExitSearch = useCallback(() => {
    if (filteredCountRef.current === 0 && searchQueryRef.current.length > 0) {
      return
    }
    isSearchModeRef.current = false
    setIsSearchMode(false)
  }, [])
  const handleEscapeEmptySearch = useCallback(() => {
    isSearchModeRef.current = false
    setIsSearchMode(false)
    onCancel?.()
  }, [onCancel])
  const {
    query: searchQuery,
    setQuery: setSearchQuery,
    cursorOffset: searchCursorOffset,
  } = useSearchInput({
    isActive: isSearchMode,
    onExit: handleExitSearch,
    onEscapeEmpty: handleEscapeEmptySearch,
  })
  searchQueryRef.current = searchQuery

  const isFastMode = useAppState(s =>
    isFastModeEnabled() ? s.fastMode : false,
  )

  const [hasToggledEffort, setHasToggledEffort] = useState(false)
  const effortValue = useAppState(s => s.effortValue)
  const [effort, setEffort] = useState<EffortLevel | undefined>(
    effortValue !== undefined
      ? (toPersistableEffort(effortValue) ??
        convertEffortValueToLevel(effortValue))
      : undefined,
  )

  // Memoize all derived values to prevent re-renders
  const modelOptions = useMemo(
    () => getModelOptions(isFastMode ?? false),
    [isFastMode],
  )

  const initialValue = useMemo(
    () => resolveInitialPickerValue(initial, modelOptions),
    [initial, modelOptions],
  )
  const [focusedValue, setFocusedValue] = useState<string | undefined>(
    initialValue,
  )

  // Ensure the initial value is in the options list
  // This handles edge cases where the user's current model (e.g., 'haiku' for 3P users)
  // is not in the base options but should still be selectable and shown as selected
  const optionsWithInitial = useMemo(
    () =>
      withCurrentModelOption(modelOptions, initial, getDefaultMainLoopModel()),
    [modelOptions, initial],
  )

  const selectOptions = useMemo(
    () =>
      optionsWithInitial.map(opt => ({
        ...opt,
        value: opt.value === null ? NO_PREFERENCE : opt.value,
      })),
    [optionsWithInitial],
  )
  const filteredOptions = useMemo(
    () => filterModelOptions(selectOptions, searchQuery),
    [selectOptions, searchQuery],
  )
  filteredCountRef.current = filteredOptions.length

  const initialFocusValue = useMemo(
    () =>
      filteredOptions.some(_ => _.value === initialValue)
        ? initialValue
        : (filteredOptions[0]?.value ?? undefined),
    [filteredOptions, initialValue],
  )
  const visibleCount = Math.min(maxVisible, filteredOptions.length)
  const [visibleToIndex, setVisibleToIndex] = useState(visibleCount)
  const hiddenCount = getHiddenModelCount(
    filteredOptions.length,
    Math.max(visibleToIndex, visibleCount),
  )

  const effectiveFocusedValue = useMemo(
    () =>
      filteredOptions.some(opt => opt.value === focusedValue)
        ? focusedValue
        : filteredOptions[0]?.value,
    [filteredOptions, focusedValue],
  )
  const focusedOption = filteredOptions.find(
    opt => opt.value === effectiveFocusedValue,
  )
  const focusedModelName = focusedOption?.label
  const focusedModel = resolveOptionModel(effectiveFocusedValue)
  const focusedEffortOptions = focusedOption?.effortOptions
  const focusedSupportsEffort = focusedOption?.disabled
    ? false
    : focusedEffortOptions
      ? focusedEffortOptions.length > 0
    : focusedModel
      ? modelSupportsEffort(focusedModel)
      : false
  const focusedSupportsMax = focusedEffortOptions
    ? focusedEffortOptions.includes('max')
    : focusedModel
      ? modelSupportsMaxEffort(focusedModel)
      : false
  const focusedDefaultEffort = getDefaultEffortLevelForOption(
    effectiveFocusedValue,
    focusedOption,
  )
  const displayEffort = effort

  const handleFocus = useCallback(
    (value: string) => {
      setFocusedValue(value)
      if (!hasToggledEffort) {
        // Like official, show the level saved for the focused model.
        const model = resolveOptionModel(value)
        const saved = model ? getInitialEffortSetting(model) : undefined
        const option = selectOptions.find(opt => opt.value === value)
        setEffort(
          saved !== undefined
            ? (toPersistableEffort(saved) ?? convertEffortValueToLevel(saved))
            : getDefaultEffortLevelForOption(value, option),
        )
      }
    },
    [hasToggledEffort, selectOptions],
  )

  const handleVisibleRangeChange = useCallback(
    ({ visibleToIndex: nextVisibleToIndex }: { visibleFromIndex: number; visibleToIndex: number }) => {
      setVisibleToIndex(nextVisibleToIndex)
    },
    [],
  )

  // Effort level cycling keybindings
  const handleCycleEffort = useCallback(
    (direction: 'left' | 'right') => {
      if (!focusedSupportsEffort) return
      setEffort(prev =>
        cycleEffortLevel(
          prev ?? focusedDefaultEffort,
          direction,
          focusedSupportsMax,
          focusedEffortOptions,
        ),
      )
      setHasToggledEffort(true)
    },
    [focusedSupportsEffort, focusedSupportsMax, focusedDefaultEffort, focusedEffortOptions],
  )

  useKeybindings(
    {
      'modelPicker:decreaseEffort': () => handleCycleEffort('left'),
      'modelPicker:increaseEffort': () => handleCycleEffort('right'),
    },
    {
      context: 'ModelPicker',
      isActive: !isSearchMode && filteredOptions.length > 0,
    },
  )

  const handleCancel = useCallback(() => {
    if (searchQuery) {
      setSearchQuery('')
      return
    }
    onCancel?.()
  }, [searchQuery, setSearchQuery, onCancel])

  const handleUpFromFirstItem = useCallback(() => {
    isSearchModeRef.current = true
    setIsSearchMode(true)
  }, [])

  const canSelectForSession =
    isStandaloneCommand &&
    onSelectForSession !== undefined &&
    effectiveFocusedValue !== undefined &&
    !focusedOption?.disabled
  useInput(
    (input, key) => {
      // Handle rapid keystrokes arriving after '/' in the same tick before
      // React commits isSearchMode=true and activates useSearchInput.
      if (isSearchModeRef.current) {
        if (key.escape) {
          if (searchQueryRef.current.length > 0) {
            searchQueryRef.current = ''
            setSearchQuery('')
          } else {
            handleEscapeEmptySearch()
          }
          return
        }
        if (key.return || key.downArrow) {
          handleExitSearch()
          return
        }
        if (key.backspace || key.delete) {
          const next = searchQueryRef.current.slice(0, -1)
          searchQueryRef.current = next
          setSearchQuery(next)
          return
        }
        if (!key.ctrl && !key.meta && input.length > 0) {
          const next = searchQueryRef.current + input
          searchQueryRef.current = next
          setSearchQuery(next)
        }
        return
      }
      if (input.startsWith('/') && !key.ctrl && !key.meta) {
        const initialQuery = input.slice(1)
        isSearchModeRef.current = true
        searchQueryRef.current = initialQuery
        setIsSearchMode(true)
        setSearchQuery(initialQuery)
        return
      }
      if (filteredOptions.length === 0) {
        if (key.escape) {
          handleCancel()
        } else if (key.upArrow) {
          isSearchModeRef.current = true
          setIsSearchMode(true)
        }
        return
      }
      if (input === 's' && !key.ctrl && !key.meta && canSelectForSession) {
        handleSelect(effectiveFocusedValue!, true)
      }
    },
    { isActive: !isSearchMode },
  )

  function handleSelect(value: string, forSession = false): void {
    logEvent('tengu_model_command_menu_effort', {
      effort:
        effort as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    if (forSession) {
      setAppState(prev => ({ ...prev, effortValue: effort ?? prev.effortValue }))
    } else if (!skipSettingsWrite) {
      // Prior comes from userSettings on disk — NOT merged settings (which
      // includes project/policy layers that must not leak into the user's
      // global ~/.claude/settings.json), and NOT AppState.effortValue (which
      // includes session-ephemeral sources like --effort CLI flag).
      // See resolvePickerEffortPersistence JSDoc.
      const pickedModel = resolveOptionModel(value) ?? getDefaultMainLoopModel()
      const effortLevel = resolvePickerEffortPersistence(
        effort,
        getDefaultEffortLevelForOption(value, selectOptions.find(opt => opt.value === value)),
        getSavedEffort(getSettingsForSource('userSettings'), pickedModel),
        hasToggledEffort,
      )
      const persistable = toPersistableEffort(effortLevel)
      if (persistable !== undefined) {
        updateSettingsForSource('userSettings', savedEffortPatch(persistable, pickedModel))
      }
      // --effort and the web's effort menu still hold unless changed here.
      const sessionEffort = hasToggledEffort
        ? effortLevel
        : getEffortForModel(value === NO_PREFERENCE ? null : value)
      setAppState(prev => ({ ...prev, effortValue: sessionEffort }))
    }

    const selectedModel = resolveOptionModel(value)
    const selectedOption = selectOptions.find(opt => opt.value === value)
    const selectedSupportsEffort = selectedOption?.disabled
      ? false
      : selectedOption?.effortOptions
        ? selectedOption.effortOptions.length > 0
      : selectedModel
        ? modelSupportsEffort(selectedModel)
        : false
    const selectedEffort =
      hasToggledEffort && selectedModel && selectedSupportsEffort
        ? effort
        : undefined
    const select = forSession ? onSelectForSession! : onSelect
    if (value === NO_PREFERENCE) {
      select(null, selectedEffort)
      return
    }
    select(
      resolveServedModelAliasForPersistence(value as ModelSetting),
      selectedEffort,
    )
  }

  const content = (
    <Box flexDirection="column">
      <Box flexDirection="column">
        <Box marginBottom={1} flexDirection="column">
          <Text color="remember" bold>
            Select model
          </Text>
          <Text dimColor>
            {headerText ??
              (getAPIProvider() === 'openai'
                ? 'Switch between OpenAI models. Your pick becomes the default for new sessions. For other model names, specify with --model.'
                : getAPIProvider() === 'gemini'
                  ? 'Switch between Gemini models. Your pick becomes the default for new sessions. For other model names, specify with --model.'
                  : 'Switch between Claude models. Your pick becomes the default for new sessions. For other/previous model names, specify with --model.')}
          </Text>
          {sessionModel && (
            <Text dimColor>
              Currently using {modelDisplayString(sessionModel)} for this
              session only (base model: {modelDisplayString(initial)}).
              Selecting a model here replaces both.
            </Text>
          )}
        </Box>

        <Box marginBottom={1}>
          <SearchBox
            query={searchQuery}
            placeholder="Search models… (/)"
            isFocused={isSearchMode}
            isTerminalFocused={isTerminalFocused}
            cursorOffset={searchCursorOffset}
            width="100%"
          />
        </Box>

        {filteredOptions.length === 0 ? (
          <Box marginBottom={1}>
            <Text dimColor>No models match &quot;{searchQuery}&quot;</Text>
          </Box>
        ) : (
          <Box flexDirection="column" marginBottom={1}>
            <Box flexDirection="column">
              <Select
                defaultValue={initialValue}
                defaultFocusValue={initialFocusValue}
                options={filteredOptions}
                highlightText={searchQuery.trim() || undefined}
                isDisabled={isSearchMode}
                onUpFromFirstItem={handleUpFromFirstItem}
                onChange={handleSelect}
                onFocus={handleFocus}
                onVisibleRangeChange={handleVisibleRangeChange}
                onCancel={handleCancel}
                visibleOptionCount={visibleCount}
              />
            </Box>
            {hiddenCount > 0 && (
              <Box paddingLeft={3}>
                <Text dimColor>… +{hiddenCount} {plural(hiddenCount, 'model')}</Text>
              </Box>
            )}
          </Box>
        )}

        {focusedOption && !focusedOption.disabled && (
          <Box marginBottom={1} flexDirection="column">
            {focusedSupportsEffort ? (
            <Text dimColor>
              <EffortLevelIndicator effort={displayEffort} />{' '}
              {formatEffortLevel(displayEffort)} effort
              {displayEffort === focusedDefaultEffort ? ` (default)` : ``}{' '}
              <Text color="subtle">←/→ to adjust</Text>
            </Text>
            ) : (
              <Text color="subtle">
                <EffortLevelIndicator effort={undefined} /> Effort not supported
                {focusedModelName ? ` for ${focusedModelName}` : ''}
              </Text>
            )}
          </Box>
        )}

        {isFastModeEnabled() ? (
          showFastModeNotice ? (
            <Box marginBottom={1}>
              <Text dimColor>
                {getAPIProvider() === 'openai' ? (
                  <>
                    Fast mode is <Text bold>ON</Text> (/fast).
                  </>
                ) : (
                  <>
                    Fast mode is <Text bold>ON</Text> and available with{' '}
                    {FAST_MODE_MODEL_DISPLAY} only (/fast). Switching to other models
                    turns it off.
                  </>
                )}
              </Text>
            </Box>
          ) : isFastModeAvailable() && !isFastModeCooldown() ? (
            <Box marginBottom={1}>
              <Text dimColor>
                Use <Text bold>/fast</Text> to turn on Fast mode
                {getAPIProvider() === 'openai'
                  ? '.'
                  : ` (${FAST_MODE_MODEL_DISPLAY} only).`}
              </Text>
            </Box>
          ) : null
        ) : null}
      </Box>

      {isStandaloneCommand && (
        <Text dimColor italic>
          {exitState.pending ? (
            <>Press {exitState.keyName} again to exit</>
          ) : isSearchMode ? (
            <Byline>
              <KeyboardShortcutHint shortcut="Enter/↓" action="select" />
              <KeyboardShortcutHint
                shortcut="Esc"
                action={searchQuery ? 'clear' : 'cancel'}
              />
            </Byline>
          ) : !focusedOption || focusedOption.disabled ? (
            <Byline>
              <ConfigurableShortcutHint
                action="select:cancel"
                context="Select"
                fallback="Esc"
                description={searchQuery ? 'clear search' : 'cancel'}
              />
              <KeyboardShortcutHint shortcut="/" action="search" />
            </Byline>
          ) : (
            <Byline>
              <KeyboardShortcutHint
                shortcut="Enter"
                action={onSelectForSession ? 'set as default' : 'confirm'}
              />
              {onSelectForSession && (
                <KeyboardShortcutHint
                  shortcut="s"
                  action="use this session only"
                />
              )}
              <ConfigurableShortcutHint
                action="select:cancel"
                context="Select"
                fallback="Esc"
                description={searchQuery ? 'clear search' : 'cancel'}
              />
              <KeyboardShortcutHint shortcut="/" action="search" />
            </Byline>
          )}
        </Text>
      )}
    </Box>
  )

  if (!isStandaloneCommand) {
    return content
  }

  return <Pane color="permission">{content}</Pane>
}

function resolveOptionModel(value?: string): string | undefined {
  if (!value) return undefined
  return value === NO_PREFERENCE
    ? getDefaultMainLoopModel()
    : parseUserSpecifiedModel(value)
}

/**
 * Keeps the current model selectable and marked: a custom model missing from
 * the list is appended, and when nothing is set but the provider list (e.g.
 * OpenAI or a gateway) has no default row, the default model is added first.
 */
export function withCurrentModelOption(
  options: ModelOption[],
  initial: string | null,
  defaultModel: string,
): ModelOption[] {
  if (initial === null) {
    if (options.some(option => option.value === null)) return options
    const served = options.find(option => option.value === defaultModel)
    return [
      {
        value: null,
        label: `Default (${modelDisplayString(defaultModel)})`,
        description: 'Current model',
        ...(served?.effortOptions && { effortOptions: served.effortOptions }),
        ...(served?.defaultEffort && { defaultEffort: served.defaultEffort }),
      },
      ...options,
    ]
  }
  if (options.some(option => option.value === resolveInitialPickerValue(initial, options))) {
    return options
  }
  return [
    ...options,
    { value: initial, label: modelDisplayString(initial), description: 'Current model' },
  ]
}

export function resolveInitialPickerValue(
  initial: string | null,
  options: ModelOption[],
): string {
  if (initial === null) return NO_PREFERENCE
  if (options.some(option => option.value === initial)) return initial
  const resolved = parseUserSpecifiedModel(initial)
  return options.some(option => option.value === resolved) ? resolved : initial
}

export function filterModelOptions<
  T extends Pick<ModelOption, 'label' | 'description'> & { value: string | null },
>(options: T[], query: string): T[] {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return options
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return options.filter(option => {
    const haystack = [
      option.label,
      option.value === null || option.value === NO_PREFERENCE
        ? ''
        : option.value,
      option.description,
    ]
      .join(' ')
      .toLowerCase()
    return tokens.every(token => haystack.includes(token))
  })
}

export function getHiddenModelCount(totalCount: number, visibleToIndex: number): number {
  return Math.max(0, totalCount - visibleToIndex)
}

export function formatEffortLevel(level: EffortLevel | undefined): string {
  if (level === undefined) return ''
  return level === 'xhigh' ? 'xHigh' : capitalize(level)
}

function EffortLevelIndicator({
  effort,
}: {
  effort?: EffortLevel
}): React.ReactNode {
  return (
    <Text color={effort ? 'claude' : 'subtle'}>
      {effortLevelToSymbol(effort ?? 'low')}
    </Text>
  )
}

export function cycleEffortLevel(
  current: EffortLevel,
  direction: 'left' | 'right',
  includeMax: boolean,
  configuredLevels?: EffortLevel[],
): EffortLevel {
  const levels: EffortLevel[] = configuredLevels && configuredLevels.length > 0
    ? configuredLevels
    : includeMax
      ? ['minimal', 'low', 'medium', 'high', 'max']
      : ['minimal', 'low', 'medium', 'high']
  // If the current level isn't in the cycle (e.g. 'max' after switching to a
  // non-Opus model), clamp to 'high'.
  const idx = levels.indexOf(current)
  const currentIndex = idx !== -1 ? idx : levels.indexOf('high')
  if (direction === 'right') {
    return levels[(currentIndex + 1) % levels.length]!
  } else {
    return levels[(currentIndex - 1 + levels.length) % levels.length]!
  }
}

function getDefaultEffortLevelForOption(
  value?: string,
  option?: Pick<ModelOption, 'defaultEffort'>,
): EffortLevel {
  if (option?.defaultEffort) return option.defaultEffort
  const resolved = resolveOptionModel(value) ?? getDefaultMainLoopModel()
  const defaultValue = getDefaultEffortForModel(resolved)
  return defaultValue !== undefined
    ? convertEffortValueToLevel(defaultValue)
    : 'high'
}
