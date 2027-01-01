import {
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { agentCommands, applyCompletion, filterCommands, findSlashToken, moveSelection, recallList, recallPrompt, type SlashCommand, typedInFull } from '../commands'
import { type Daybreak, type HistoryScope, loadPromptHistory, recordPrompt } from '../api'
import { formatBytes, mentionPath } from '../files'
import { type Approval, type ApprovalChoice, type ApprovalExtra, approvalRules, approvalScope, approvalUpdates, type CodexAppMention, type ContextUsage, type Goal, type ModelOption, type PromptDecoration, type Todo } from '../protocol'
import { modColor } from './Mods'
import { approvalText, type AskQuestion, parseAskQuestions } from '../tools'
import { modelName, modelOption } from './Message'
import { FootMenu, modeOf, nextMode, offeredModes, SendIcon, type T } from './ui'

const FALLBACK_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const DAYBREAK: Daybreak[] = ['off', 'blue', 'red']

/** `Opus 5.5 · high`: the model button's label. */
export function modelButtonLabel(
  model: string | undefined,
  effort: string | undefined,
  models: ModelOption[],
  t: T,
  runs?: string,
): string {
  // `default` is named by the model it resolves to, like the prototype's `Opus 5.5 · high`:
  // `runs` when the server said (a saved model), else the default row's, else a list without a
  // default row (a ChatGPT sign-in) runs its first model.
  const resolved =
    !model || model === 'default'
      ? (runs ?? models.find(m => m.value === 'default')?.resolvedModel ?? (models.some(m => m.value === 'default') ? model : models[0]?.value) ?? model)
      : model
  const name = modelName(resolved, models) ?? t('model')
  return effort ? `${name} · ${effort}` : name
}

/** The description without the leading model name and the prices: `Best for everyday, complex tasks`. */
function modelHint(m: ModelOption): string | undefined {
  const parts = (m.description ?? '').split(' · ')
  if (parts[0]?.startsWith(`${m.displayName} `)) {
    // `Opus 5.5 · …` leads with the full name; a sentence `GPT-6.1 Terra Codex model.` keeps its rest.
    if (parts.length > 1) parts.shift()
    else parts[0] = parts[0].slice(m.displayName.length + 1)
  }
  return parts.filter(p => p && !p.startsWith('$')).join(' · ') || undefined
}

/** Model list and effort levels, the prototype's `#model-menu`. */
/** The effort level shown as active in the picker when `effort` is unset (model default). */
export function effectiveEffort(
  effort: string | undefined,
  levels: string[],
  fallback?: string,
): string | undefined {
  if (effort) return effort
  if (fallback && levels.includes(fallback)) return fallback
  if (levels.includes('medium')) return 'medium'
  if (levels.includes('high')) return 'high'
  return levels[0]
}

/**
 * The effort levels the menu offers for `model` (the default model's when unset), plus the current
 * level when the model does not list it (a settings `effortLevel`), so the menu matches the chip.
 */
export function effortChoices(model: string | undefined, models: ModelOption[], effort: string | undefined): string[] {
  const opt = modelOption(model, models) ?? models.find(m => m.value === 'default')
  if (opt?.supportsEffort === false) return effort ? [effort] : []
  const listed = opt?.effortLevels
  const levels = listed?.length ? listed : FALLBACK_EFFORTS
  return effort && !levels.includes(effort) ? [...levels, effort] : levels
}

export const DEFAULT_CONTEXT_WINDOW_TIERS = [
  100_000,
  128_000,
  200_000,
  272_000,
  320_000,
  400_000,
  500_000,
  1_000_000,
]

/**
 * The context-window stops for `model`: auto (null), then its tiers, plus a configured window that is
 * not a tier; a window above the model maximum shows as the maximum, which is what it resolves to.
 * An unlisted custom model without reported window bounds offers all tiers, matching the CLI.
 */
export function contextWindowChoices(
  model: string | undefined,
  models: ModelOption[],
  value: number | null | undefined,
): (number | null)[] {
  const matched = modelOption(model, models)
  const tiers = matched
    ? (matched.contextWindowTiers ?? [])
    : model && model !== 'default'
      ? DEFAULT_CONTEXT_WINDOW_TIERS
      : (models.find(m => m.value === 'default')?.contextWindowTiers ??
          (models.length === 0 ? DEFAULT_CONTEXT_WINDOW_TIERS : []))
  if (tiers.length === 0) return []
  if (typeof value === 'number' && value < tiers.at(-1)! && !tiers.includes(value)) {
    return [null, ...[...tiers, value].sort((a, b) => a - b)]
  }
  return [null, ...tiers]
}

/** 272000 → "272k", 1000000 → "1M". */
export function formatWindow(tokens: number): string {
  return tokens >= 1_000_000 ? `${+(tokens / 1_000_000).toFixed(2)}M` : `${Math.round(tokens / 1000)}k`
}

/**
 * The model rows shown before "More models": the first four plus the current one. A list with
 * only one more row than that shows it rather than a "More models" row.
 */
export function shownModels(models: ModelOption[], current: string | undefined, expanded: boolean): ModelOption[] {
  if (expanded || models.length <= 5) return models
  return models.filter((m, i) => i < 4 || m.value === current)
}

/**
 * Multi-token case-insensitive model filter matching display name, model ID, resolved ID,
 * and description. Empty/whitespace queries return the original list unchanged.
 */
export function filterWebModels(models: ModelOption[], query: string): ModelOption[] {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return models
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return models.filter(m => {
    const haystack = [
      m.displayName,
      m.value === 'default' ? '' : m.value,
      m.resolvedModel ?? '',
      m.description ?? '',
    ]
      .join(' ')
      .toLowerCase()
    return tokens.every(token => haystack.includes(token))
  })
}

const CUSTOM_MODEL_RE = /^[^\s\p{C}-](?:[^\p{C}\p{Zl}\p{Zp}]{0,126}[^\s\p{C}])?$/u

/** Matches server validation for custom model IDs passed via `--model` / `set_model`. */
export function isValidCustomModel(value: string): boolean {
  return value !== 'default' && CUSTOM_MODEL_RE.test(value)
}

export function QuickCustomModelButton({
  t,
  query,
  showHint = false,
  onApply,
}: {
  t: T
  query: string
  showHint?: boolean
  onApply: (value: string) => void
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      className="mm-custom-pick"
      aria-checked="false"
      onClick={() => onApply(query)}
    >
      <span className="mm-name">{t('useCustomModel', { model: query })}</span>
      {showHint && <small>{t('customModel')}</small>}
    </button>
  )
}

export function CustomModelInputRow({
  t,
  value,
  onChange,
  onApply,
}: {
  t: T
  value: string
  onChange: (value: string) => void
  onApply: (value: string) => void
}) {
  const trimmed = value.trim()
  const valid = isValidCustomModel(trimmed)
  return (
    <div className="mm-custom">
      <input
        className="mm-custom-input"
        placeholder={t('customModelPlaceholder')}
        aria-label={t('customModel')}
        autoComplete="off"
        value={value}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && valid) {
            e.preventDefault()
            onApply(trimmed)
          }
        }}
      />
      <button
        type="button"
        className="mm-custom-btn"
        disabled={!valid}
        onClick={() => onApply(trimmed)}
      >
        {t('customModelUse')}
      </button>
    </div>
  )
}

export function ModelMenu({
  t,
  model,
  effort,
  defaultEffort,
  models,
  onModel,
  onEffort,
  close,
  heading,
  locked = false,
  daybreak,
  contextWindow,
}: {
  t: T
  model: string | undefined
  effort: string | undefined
  /** Effort level to highlight when `effort` is unset. */
  defaultEffort?: string
  models: ModelOption[]
  onModel: (value: string) => void
  onEffort?: (level: string) => void
  close: () => void
  /** In place of "Model" (a project task's menu says when a pick applies). */
  heading?: string
  /** Shown but not changeable (a running task keeps its model). */
  locked?: boolean
  /** The Daybreak access program, offered under a ChatGPT sign-in. */
  daybreak?: { value: string; onChange: (value: Daybreak) => void }
  /** The session's context window (null is auto), from the model's tiers. */
  contextWindow?: { value: number | null | undefined; onChange: (value: number | null) => void }
}) {
  const current = modelOption(model, models)
  const activeCustom = model && model !== 'default' && !current ? model : undefined
  const tiers = contextWindowChoices(model, models, contextWindow?.value)
  const maxWindow = tiers.at(-1)
  const selectedWindow =
    typeof contextWindow?.value === 'number' && typeof maxWindow === 'number'
      ? Math.min(contextWindow.value, maxWindow)
      : null
  const levels = effortChoices(model, models, effort)
  const selectedEffort = effectiveEffort(effort, levels, defaultEffort)
  const listRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [customModel, setCustomModel] = useState(activeCustom ?? '')
  useEffect(() => {
    if (activeCustom !== undefined) setCustomModel(activeCustom)
  }, [activeCustom])
  useLayoutEffect(() => {
    const list = listRef.current
    const active = list?.querySelector<HTMLElement>('[aria-checked="true"]')
    if (!list || !active) return
    const top = active.offsetTop
    const bottom = top + active.offsetHeight
    if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight
    } else if (top < list.scrollTop) {
      list.scrollTop = top
    }
  }, [])
  const trimmedQuery = query.trim()
  const shown = filterWebModels(models, trimmedQuery)
  const showActiveCustom =
    Boolean(activeCustom) && (!trimmedQuery || activeCustom!.toLowerCase().includes(trimmedQuery.toLowerCase()))
  const canQuickUseCustom =
    !locked &&
    Boolean(trimmedQuery) &&
    isValidCustomModel(trimmedQuery) &&
    !models.some(m => m.value === trimmedQuery) &&
    activeCustom !== trimmedQuery
  const applyCustom = (value: string) => {
    if (locked || !isValidCustomModel(value)) return
    onModel(value)
    close()
  }
  return (
    <>
      {(heading || locked || models.length === 0) && <div className="mh">{heading ?? t('modelGroup')}</div>}
      {!locked && models.length > 0 && (
        <input
          className="mm-search"
          placeholder={t('searchModels')}
          aria-label={t('searchModels')}
          autoComplete="off"
          autoFocus
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && trimmedQuery) {
              if (shown.length > 0) {
                e.preventDefault()
                onModel(shown[0]!.value)
                close()
              } else if (canQuickUseCustom) {
                e.preventDefault()
                applyCustom(trimmedQuery)
              }
            }
          }}
        />
      )}
      <div className="mm-list" ref={listRef}>
        {shown.length === 0 && !showActiveCustom && trimmedQuery ? (
          <div className="mm-empty">{t('noModelsMatch', { q: trimmedQuery })}</div>
        ) : (
          shown.map(m => (
            <button
              type="button"
              role="menuitemradio"
              key={m.value}
              disabled={locked}
              aria-checked={current?.value === m.value}
              onClick={() => {
                onModel(m.value)
                close()
              }}
            >
              <span className="mm-name">{modelName(m.value, models) ?? m.displayName}</span>
              {modelHint(m) && <small title={modelHint(m)}>{modelHint(m)}</small>}
            </button>
          ))
        )}
        {showActiveCustom && (
          <button
            type="button"
            role="menuitemradio"
            key={`custom:${activeCustom}`}
            disabled={locked}
            aria-checked="true"
            onClick={() => {
              onModel(activeCustom!)
              close()
            }}
          >
            <span className="mm-name">{activeCustom}</span>
            <small>{t('customModel')}</small>
          </button>
        )}
        {canQuickUseCustom && (
          <QuickCustomModelButton
            t={t}
            query={trimmedQuery}
            showHint
            onApply={applyCustom}
          />
        )}
      </div>
      {!locked && (
        <CustomModelInputRow
          t={t}
          value={customModel}
          onChange={setCustomModel}
          onApply={applyCustom}
        />
      )}
      {((onEffort && levels.length > 0) || (contextWindow && tiers.length > 1)) && (
        <div className="mm-effort">
          {onEffort && levels.length > 0 && (
            <>
              <div className="mh">{t('effort')}</div>
              <div className="seg" role="radiogroup" aria-label={t('effort')}>
                {levels.map(level => (
                  <button
                    type="button"
                    role="radio"
                    key={level}
                    disabled={locked}
                    aria-checked={selectedEffort === level}
                    onClick={() => onEffort(level)}
                  >
                    {level}
                  </button>
                ))}
              </div>
            </>
          )}
          {contextWindow && tiers.length > 1 && (
            <>
              <div className="mh">{t('contextWindow')}</div>
              <div className="seg" role="radiogroup" aria-label={t('contextWindow')}>
                {tiers.map(tier => (
                  <button
                    type="button"
                    role="radio"
                    key={tier ?? 'auto'}
                    disabled={locked}
                    aria-checked={selectedWindow === tier}
                    onClick={() => contextWindow.onChange(tier)}
                  >
                    {tier === null ? 'auto' : formatWindow(tier)}
                  </button>
                ))}
              </div>
            </>
          )}
          {daybreak && (
            <>
              <div className="mh">Daybreak</div>
              <div className="seg" role="radiogroup" aria-label="Daybreak">
                {DAYBREAK.map(value => (
                  <button
                    type="button"
                    role="radio"
                    key={value}
                    aria-checked={daybreak.value === value}
                    onClick={() => daybreak.onChange(value)}
                  >
                    {value}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </>
  )
}

/** The five permission modes with their marks and one-line descriptions. */
export function ModeItems({
  t,
  mode,
  plan,
  auto,
  onMode,
  close,
}: {
  t: T
  mode: string
  /** Settings allow plan mode. */
  plan?: boolean
  /** Selected model supports auto mode. */
  auto?: boolean
  onMode: (mode: string) => void
  close: () => void
}) {
  return (
    <>
      {offeredModes(plan, mode, auto).map(m => (
        <button
          type="button"
          role="menuitemradio"
          key={m.key}
          aria-checked={mode === m.key}
          onClick={() => {
            onMode(m.key)
            close()
          }}
        >
          <span className="mono">{m.mark}</span>
          {t(m.labelKey)}
          <small>{t(m.desc)}</small>
        </button>
      ))}
    </>
  )
}

/** The `+` menu: files, images and the `/` skill palette. */
export function PlusMenu({
  t,
  className,
  onFiles,
  onImages,
  onSkill,
  onMention,
  skills,
}: {
  t: T
  className: string
  onFiles: () => void
  onImages: () => void
  onSkill: () => void
  onMention?: () => void
  skills: string[]
}) {
  return (
    <div className={`pop plusmenu ${className}`.trim()}>
      <button type="button" onClick={onFiles}>
        <span className="mono">F</span>
        <span>
          {t('uploadFile')}
          <small>{t('uploadFileHint')}</small>
        </span>
      </button>
      <button type="button" onClick={onImages}>
        <span className="mono">I</span>
        <span>
          {t('addImage')}
          <small>{t('addImageHint')}</small>
        </span>
      </button>
      <button type="button" onClick={onSkill}>
        <span className="mono">/</span>
        <span>
          {t('useSkill')}
          <small>{skills.length ? `${skills.slice(0, 3).join(t('listSep'))}${skills.length > 3 ? '…' : ''}` : '/'}</small>
        </span>
      </button>
      {onMention && (
        <button type="button" onClick={onMention}>
          <span className="mono">@</span>
          <span>
            {t('mentionFile')}
            <small>{t('mentionFileHint')}</small>
          </span>
        </button>
      )}
    </div>
  )
}

function Attachments({ t, files, setFiles }: { t: T; files: File[]; setFiles: (f: File[]) => void }) {
  if (!files.length) return null
  return (
    <div className="attachments">
      {files.map((file, i) => (
        <span className="att attachment" key={`${file.name}-${i}`}>
          <span className="kind">{(file.name.split('.').at(-1) ?? '').slice(0, 4).toUpperCase()}</span>
          <span>{file.name}</span>
          <small>{formatBytes(file.size)}</small>
          <button
            type="button"
            aria-label={t('removeAttachment', { name: file.name })}
            onClick={() => setFiles(files.filter((_, j) => j !== i))}
          >
            ×
          </button>
        </span>
      ))}
    </div>
  )
}

/** Placeholder shortens on narrow screens, like the prototype's setPlaceholder. */
function usePlaceholder(t: T): string {
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 560px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 560px)')
    const on = () => setNarrow(query.matches)
    query.addEventListener('change', on)
    return () => query.removeEventListener('change', on)
  }, [])
  return t(narrow ? 'composerPlaceholderShort' : 'composerPlaceholder')
}

/**
 * The input box shared by the chat and the start page: textarea, `/` palette,
 * attachments, `+` menu and the send (or stop) button. `start` draws the
 * prototype's `.wl-box`, otherwise `.cbox`: the text, then its `.crow` of controls and send.
 */
export function InputBox({
  t,
  start,
  busy,
  disabled: disabledProp,
  signedOut,
  draft,
  setDraft,
  onSend,
  onSendNow,
  onStop,
  onFocus,
  files,
  setFiles,
  commands = [],
  hiddenCommands,
  skills = [],
  onShiftTab,
  crow,
  listFiles,
  apps = [],
  prompts = [],
  history,
  placeholder,
  targets,
  quote,
  onQuote,
  decorations,
  modRows = [],
  onModRow,
}: {
  t: T
  start?: boolean
  busy: boolean
  disabled?: boolean
  /** Signed out: the box is disabled and says why (prototype `setPlaceholder`). */
  signedOut?: boolean
  draft: string
  setDraft: (v: string) => void
  onSend: () => void
  /** ctrl+enter, like the TUI's chat:sendNow: run without waiting behind the turn. */
  onSendNow?: () => void
  onStop: () => void
  onFocus?: () => void
  files: File[]
  setFiles: (files: File[]) => void
  commands?: SlashCommand[]
  hiddenCommands?: string[]
  skills?: string[]
  onShiftTab?: () => void
  /** The row under the box (chat only): gets the `+` button as its first child. */
  crow?: ReactNode
  /** Workspace files matching an `@` query, relative to the working directory. */
  listFiles?: (query: string) => Promise<string[]>
  /** ChatGPT apps an `@codex-app:<mention>` can call on. */
  apps?: CodexAppMention[]
  /** Prompts sent in this chat, oldest first, for ↑ / ↓. */
  prompts?: string[]
  /** The folder's ↑ history (shared with the CLI): ↑ goes on into it, and what is sent here is added. */
  history?: HistoryScope
  /** Replaces the chat placeholder (a project's coordinator and task boxes). */
  placeholder?: string
  /**
   * Tasks or agents an `@` can reference inline at any cursor position in this chat (#1800).
   * Note: `@` picks insert plain inline text (`@Name `) at the caret and never auto-forward messages.
   */
  targets?: MentionTarget[]
  /** Text from the conversation this message replies to; sent ahead of the draft as a blockquote. */
  quote?: string
  onQuote?: (quote: string | undefined) => void
  /** How Mods mark the draft (`prompt.edit` decorations), drawn under the text. */
  decorations?: PromptDecoration[]
  /** Completions a Mod offers for the token being typed (`prompt.complete`). */
  modRows?: { text: string; label?: string; description?: string }[]
  onModRow?: (row: { text: string }) => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const imagePicker = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const paletteId = useId()
  const disabled = disabledProp || signedOut
  const chatPlaceholder = usePlaceholder(t)
  const [plusOpen, setPlusOpen] = useState(false)
  const plusRef = useRef<HTMLButtonElement>(null)
  const [selected, setSelected] = useState(0)
  // Esc closes the palette for this exact draft; typing reopens it.
  const [dismissed, setDismissed] = useState<string>()
  // Once the draft moves on, the same text typed again later opens the palette again.
  useEffect(() => {
    if (dismissed !== undefined && draft !== dismissed) setDismissed(undefined)
  }, [draft, dismissed])
  // Caret position for the current draft (falls back to draft.length when draft changes externally).
  const [cursor, setCursor] = useState<{ draft: string; pos: number }>()
  const caret = cursor?.draft === draft ? cursor.pos : draft.length
  const [fileHits, setFileHits] = useState<{ query: string; files: string[] }>()
  const [recall, setRecall] = useState<{ index: number; text: string }>()
  const [shared, setShared] = useState<string[]>([])
  const recallable = useMemo(() => recallList(prompts, shared), [prompts, shared])
  const historyCwd = history?.cwd
  const loadShared = useCallback(() => {
    if (historyCwd) loadPromptHistory(historyCwd).then(setShared, () => {})
  }, [historyCwd])
  useEffect(() => {
    setShared([])
    loadShared()
  }, [loadShared])
  const mentions = Boolean(listFiles || targets?.length || apps.length)
  const mention = mentions && dismissed !== draft ? findMentionToken(draft, caret) : undefined
  const slash = !mention && dismissed !== draft ? findSlashToken(draft, caret) : undefined
  const fileMatches = mention && fileHits?.query === mention.query ? fileHits.files : []
  const targetMatches = mention && targets?.length ? matchTargets(targets, mention.query) : []
  const appMatches = mention ? matchApps(apps, mention.query) : []
  const mentionCount = targetMatches.length + appMatches.length + fileMatches.length
  const matches = slash ? filterCommands(commands, slash.query, hiddenCommands) : []
  const modMatches = mentionCount || matches.length || dismissed === draft || !onModRow ? [] : modRows
  const listLength = mentionCount || matches.length || modMatches.length
  const active = Math.min(selected, listLength - 1)
  const mentionQuery = mention?.query
  useEffect(() => {
    if (mentionQuery === undefined || !listFiles) return
    let stale = false
    const timer = setTimeout(() => {
      listFiles(mentionQuery).then(
        files => !stale && setFileHits({ query: mentionQuery, files }),
        () => !stale && setFileHits({ query: mentionQuery, files: [] }),
      )
    }, 120)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [mentionQuery, listFiles])
  const syncCursor = (el: HTMLTextAreaElement) => {
    const pos = el.selectionStart ?? el.value.length
    setCursor(cur => (cur?.draft === el.value && cur.pos === pos ? cur : { draft: el.value, pos }))
  }
  // Where a pick puts the caret, set as soon as the new draft is in the box: a frame later could
  // land after the person's next edit and undo its selection.
  const caretAfterPick = useRef<number>(undefined)
  useLayoutEffect(() => {
    if (caretAfterPick.current === undefined) return
    box.current?.setSelectionRange(caretAfterPick.current, caretAfterPick.current)
    caretAfterPick.current = undefined
  })
  const commitCompletion = (startPos: number, endPos: number, token: string) => {
    const next = applyCompletion(draft, startPos, endPos, token)
    setDraft(next.draft)
    setCursor({ draft: next.draft, pos: next.caret })
    setSelected(0)
    caretAfterPick.current = next.caret
  }
  const pickFile = (path: string) => {
    if (!mention) return
    const token = /\s/.test(path) ? mentionPath(path) : `@${path}`
    commitCompletion(mention.start, mention.end, token)
  }
  const pickTarget = (x: MentionTarget) => {
    if (!mention) return
    commitCompletion(mention.start, mention.end, `@${x.name}`)
  }
  const pickApp = (app: CodexAppMention) => {
    if (!mention) return
    commitCompletion(mention.start, mention.end, `@codex-app:${app.mention}`)
  }
  const pickMention = (i: number) => {
    if (i < targetMatches.length) return pickTarget(targetMatches[i]!)
    const a = i - targetMatches.length
    if (a < appMatches.length) return pickApp(appMatches[a]!)
    pickFile(fileMatches[a - appMatches.length]!)
  }
  useEffect(() => {
    if (active >= 0) {
      document.getElementById(`${paletteId}-${active}`)?.scrollIntoView({ block: 'nearest' })
    }
  }, [active, paletteId])
  useEffect(() => {
    if (!plusOpen) return
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.plusmenu, .plus')) setPlusOpen(false)
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      plusRef.current?.focus()
      setPlusOpen(false)
    }
    document.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [plusOpen])
  // Grow with the text up to the CSS max-height. A hidden box (a project page is
  // showing) measures 0: keep the CSS height and measure again once it is shown.
  useEffect(() => {
    const el = box.current
    if (!el || start) return
    const grow = () => {
      el.style.height = ''
      if (el.scrollHeight) el.style.height = `${Math.min(el.scrollHeight, 160)}px`
    }
    grow()
    const seen = new ResizeObserver(() => {
      if (!el.style.height) grow()
    })
    seen.observe(el)
    return () => seen.disconnect()
  }, [draft, start])
  useEffect(() => {
    if (quote) box.current?.focus()
  }, [quote])
  // Typed prompts join the folder's history, as the CLI adds each prompt it submits.
  const sendNow = (now = false) => {
    const text = draft.trim()
    if (history && text && !disabled) {
      recordPrompt(history, text).then(loadShared, () => {})
      setShared(s => [text, ...s.filter(p => p !== text)])
    }
    if (now && onSendNow) onSendNow()
    else onSend()
  }
  const pick = (command: SlashCommand) => {
    if (slash) commitCompletion(slash.start, slash.end, `/${command.name}`)
    else {
      const next = `/${command.name} `
      setDraft(next)
      setCursor({ draft: next, pos: next.length })
      setSelected(0)
      caretAfterPick.current = next.length
    }
  }
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files]
    if (!pasted.length) return
    e.preventDefault()
    setFiles([...files, ...pasted])
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionCount && !e.nativeEvent.isComposing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSelected(moveSelection(active, e.key === 'ArrowDown' ? 1 : -1, mentionCount))
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
        e.preventDefault()
        pickMention(active)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setDismissed(draft)
        return
      }
    }
    // ↑ on an empty input (or on a recalled prompt left as it was) walks back through the sent prompts.
    const recalling = recall !== undefined && recall.index >= 0 && draft === recall.text
    if ((e.key === 'ArrowUp' || (e.key === 'ArrowDown' && recalling)) && (draft === '' || recalling) && !matches.length) {
      const next = recallPrompt(recallable, recalling ? recall.index : -1, e.key === 'ArrowUp' ? 1 : -1)
      if (next) {
        e.preventDefault()
        setRecall(next)
        setDraft(next.text)
        return
      }
    }
    if (matches.length && !e.nativeEvent.isComposing) {
      const command = matches[active]!
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSelected(moveSelection(active, e.key === 'ArrowDown' ? 1 : -1, matches.length))
        return
      }
      // Enter on a fully typed command sends the message; otherwise it completes the active `/token`.
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault()
        pick(command)
        return
      }
      const slashText = slash ? draft.slice(slash.start, slash.end) : draft
      if (e.key === 'Enter' && !e.shiftKey && !typedInFull(slashText, command)) {
        e.preventDefault()
        pick(command)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setDismissed(draft)
        return
      }
    }
    if (modMatches.length && !e.nativeEvent.isComposing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSelected(moveSelection(active, e.key === 'ArrowDown' ? 1 : -1, modMatches.length))
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
        e.preventDefault()
        onModRow?.(modMatches[active]!)
        setSelected(0)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setDismissed(draft)
        return
      }
    }
    if (e.key === 'Tab' && e.shiftKey && onShiftTab) {
      e.preventDefault()
      onShiftTab()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      sendNow(e.ctrlKey || e.metaKey)
    }
    if (e.key === 'Escape' && busy) onStop()
  }
  const skillSet = new Set(skills)
  const palette = mentionCount > 0 ? (
    <div className="pop" id={paletteId} role="listbox" aria-label={t('completions')}>
      {targetMatches.length > 0 && (
        <div className="sec">{t('mentionTaskRefs')}</div>
      )}
      {targetMatches.map((x, i) => (
        <button
          type="button"
          key={x.id}
          id={`${paletteId}-${i}`}
          className="opt"
          role="option"
          aria-selected={i === active}
          onMouseDown={e => e.preventDefault()}
          onMouseEnter={() => setSelected(i)}
          onClick={() => pickTarget(x)}
        >
          <b title={x.name}>@{x.name}</b>
          <span>{x.detail}</span>
          <em>{x.tag}</em>
        </button>
      ))}
      {appMatches.length > 0 && <div className="sec">{t('chatgptApps')}</div>}
      {appMatches.map((app, a) => {
        const i = a + targetMatches.length
        return (
          <button
            type="button"
            key={app.mention}
            id={`${paletteId}-${i}`}
            className="opt"
            role="option"
            aria-selected={i === active}
            onMouseDown={e => e.preventDefault()}
            onMouseEnter={() => setSelected(i)}
            onClick={() => pickApp(app)}
          >
            <b title={`@codex-app:${app.mention}`}>@{app.name}</b>
            <span>{app.description ?? `codex-app:${app.mention}`}</span>
            <em>{t('appTag')}</em>
          </button>
        )
      })}
      {fileMatches.length > 0 && (targetMatches.length + appMatches.length > 0 || !mention?.query) && (
        <div className="sec">{t('workspaceFiles')}</div>
      )}
      {fileMatches.map((path, f) => {
        const i = f + targetMatches.length + appMatches.length
        return (
          <button
            type="button"
            key={path}
            id={`${paletteId}-${i}`}
            className="opt"
            role="option"
            aria-selected={i === active}
            onMouseDown={e => e.preventDefault()}
            onMouseEnter={() => setSelected(i)}
            onClick={() => pickFile(path)}
          >
            <b title={`@${path}`}>@{path}</b>
            <span>{path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : './'}</span>
            <em>{t('fileTag')}</em>
          </button>
        )
      })}
    </div>
  ) : matches.length > 0 ? (
    <div className="pop" id={paletteId} role="listbox" aria-label={t('completions')}>
      {matches.map((command, i) => {
        const isSkill = skillSet.has(command.name)
        const section = isSkill ? 'Skills' : t('commandsSection')
        const prev = matches[i - 1]
        const description = `${command.description}${command.aliases?.length ? ` (${command.aliases.join(', ')})` : ''}`
        const head =
          !slash?.query && (!prev || skillSet.has(prev.name) !== isSkill) ? (
            <div className="sec" key={`sec-${section}`}>
              {section}
            </div>
          ) : null
        return [
          head,
          <button
            type="button"
            key={command.name}
            id={`${paletteId}-${i}`}
            className="opt"
            role="option"
            aria-selected={i === active}
            // Keep focus in the textarea.
            onMouseDown={e => e.preventDefault()}
            onMouseEnter={() => setSelected(i)}
            onClick={() => pick(command)}
          >
            <b title={`/${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ''}`}>
              /{command.name}
              {command.argumentHint && <small> {command.argumentHint}</small>}
            </b>
            <span title={description}>{description}</span>
            <em>{isSkill ? t('skillTag') : t('commandTag')}</em>
          </button>,
        ]
      })}
    </div>
  ) : modMatches.length > 0 && (
    <div className="pop" id={paletteId} role="listbox" aria-label={t('modSuggestions')}>
      {modMatches.map((row, i) => (
        <button
          type="button"
          key={row.text}
          id={`${paletteId}-${i}`}
          className="opt"
          role="option"
          aria-selected={i === active}
          onMouseDown={e => e.preventDefault()}
          onMouseEnter={() => setSelected(i)}
          onClick={() => onModRow?.(row)}
        >
          <b title={row.text}>{row.label ?? row.text}</b>
          <span title={row.description}>{row.description}</span>
        </button>
      ))}
    </div>
  )
  const plus = (
    <button
      type="button"
      className="plus"
      ref={plusRef}
      aria-label={t('addFileOrSkill')}
      aria-expanded={plusOpen}
      disabled={disabled}
      onClick={() => setPlusOpen(!plusOpen)}
    >
      +
    </button>
  )
  const insertTrigger = (ch: '/' | '@') => {
    setPlusOpen(false)
    const pos = box.current?.selectionStart ?? caret
    const end = box.current?.selectionEnd ?? pos
    const before = draft.slice(0, pos)
    const after = draft.slice(end)
    const needSpace =
      ch === '/' ? /[A-Za-z0-9_.:~/@-]$/.test(before) : /[A-Za-z0-9._%+-]$/.test(before)
    const inserted = `${needSpace ? ' ' : ''}${ch}`
    const next = `${before}${inserted}${after}`
    const nextCaret = before.length + inserted.length
    setDraft(next)
    setCursor({ draft: next, pos: nextCaret })
    setSelected(0)
    caretAfterPick.current = nextCaret
    box.current?.focus()
  }
  const plusMenu = plusOpen && (
    <PlusMenu
      t={t}
      className={start ? 'wl-plus' : ''}
      skills={skills}
      onFiles={() => {
        setPlusOpen(false)
        picker.current?.click()
      }}
      onImages={() => {
        setPlusOpen(false)
        imagePicker.current?.click()
      }}
      onSkill={() => insertTrigger('/')}
      onMention={listFiles && (() => insertTrigger('@'))}
    />
  )
  const textarea = (
    <textarea
      ref={box}
      value={draft}
      placeholder={
        signedOut
          ? t('signInToSend')
          : start
            ? t('startPlaceholder')
            : (placeholder ?? chatPlaceholder)
      }
      aria-label={t('message')}
      disabled={disabled}
      role="combobox"
      aria-expanded={listLength > 0}
      aria-controls={paletteId}
      aria-autocomplete="list"
      aria-activedescendant={listLength ? `${paletteId}-${active}` : undefined}
      onChange={e => {
        setDraft(e.target.value)
        setSelected(0)
        syncCursor(e.target)
      }}
      onClick={e => syncCursor(e.currentTarget)}
      onSelect={e => syncCursor(e.currentTarget)}
      onKeyUp={e => syncCursor(e.currentTarget)}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onFocus={onFocus}
      onScroll={e => {
        if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop
      }}
      autoFocus={start}
    />
  )
  const mirror = useRef<HTMLDivElement>(null)
  const marked = decorations?.length ? (
    <div className="cdeco">
      <div className="cdeco-mirror" ref={mirror} aria-hidden="true">
        {decoratedRuns(draft, decorations).map((run, i) =>
          run.mark ? (
            <span key={i} style={decorationStyle(run.mark)}>
              {run.text}
            </span>
          ) : (
            run.text
          ),
        )}
        {'\n'}
      </div>
      {textarea}
    </div>
  ) : (
    textarea
  )
  const inputs = (
    <>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        aria-label={t('uploadFile')}
        onChange={e => {
          setFiles([...files, ...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
      <input
        ref={imagePicker}
        type="file"
        accept="image/*"
        multiple
        hidden
        aria-label={t('addImage')}
        onChange={e => {
          setFiles([...files, ...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
    </>
  )
  // With text in the box a running turn still takes it (queued, fed in between tool calls),
  // while keeping the stop button reachable so mouse users can interrupt at any time.
  const hasInput = Boolean(draft.trim() || files.length)
  const stopBtn = (
    <button type="button" className="send stop-btn" aria-label={t('stop')} title={t('stop')} onClick={onStop}>
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor" />
      </svg>
    </button>
  )
  const submitBtn = (
    <button
      type="submit"
      className="send"
      aria-label={start ? t('start') : t('send')}
      title={start ? t('start') : t('send')}
      disabled={disabled || !hasInput}
    >
      <SendIcon />
    </button>
  )
  const send = busy ? (
    hasInput ? (
      <span className="send-acts">
        {stopBtn}
        {submitBtn}
      </span>
    ) : (
      stopBtn
    )
  ) : (
    submitBtn
  )
  const submit = (e: FormEvent) => {
    e.preventDefault()
    sendNow()
  }
  // Files dropped on the box attach to it; a page area that also takes drops sees `defaultPrevented`.
  const drop = {
    onDragOver: (e: DragEvent) => {
      if (!disabled && e.dataTransfer.types.includes('Files')) e.preventDefault()
    },
    onDrop: (e: DragEvent) => {
      if (disabled || !e.dataTransfer.files.length) return
      e.preventDefault()
      setFiles([...files, ...e.dataTransfer.files])
    },
  }
  if (start) {
    return (
      <form className="wl-box" onSubmit={submit} {...drop}>
        <Attachments t={t} files={files} setFiles={setFiles} />
        {palette}
        {textarea}
        {inputs}
        <div className="row" style={{ position: 'relative' }}>
          {plus}
          {plusMenu}
          {send}
        </div>
      </form>
    )
  }
  return (
    <form onSubmit={submit} {...drop}>
      {palette}
      {plusMenu}
      <Attachments t={t} files={files} setFiles={setFiles} />
      <div
        className="cbox"
        onMouseDown={e => {
          const target = e.target as HTMLElement
          if (target.closest('button, a, input, textarea, select, [role="menu"], [role="listbox"]')) return
          if (box.current && document.activeElement !== box.current) {
            e.preventDefault()
            box.current.focus()
          }
        }}
      >
        {inputs}
        {quote && (
          <div className="cquote">
            <span className="cquote-text" title={quote}>
              {quote}
            </span>
            <button
              type="button"
              className="x"
              aria-label={t('removeQuote')}
              title={t('removeQuote')}
              onClick={() => {
                onQuote?.(undefined)
                box.current?.focus()
              }}
            >
              ×
            </button>
          </div>
        )}
        <div className="cin">{marked}</div>
        <div className="crow">
          {plus}
          {crow}
          {send}
        </div>
      </div>
    </form>
  )
}

/** A task or agent the composer's `@` can reference inline at any cursor position (never auto-forwards; see #1800). */
export type MentionTarget = { id: string; name: string; detail: string; tag: string }

export type MentionToken = { start: number; end: number; query: string }

/**
 * The active `@query` token immediately before `caret` (default: end of `draft`).
 * Matches at start, after whitespace, or after CJK/punctuation, while ignoring email addresses
 * and ASCII identifiers (`user@example.com`, `a@/b`) and tokens followed by whitespace.
 */
export function findMentionToken(draft: string, caret = draft.length): MentionToken | undefined {
  const pos = Math.max(0, Math.min(caret, draft.length))
  const before = draft.slice(0, pos)
  const match = /(^|[^A-Za-z0-9._%+-])@([^\s"]*)$/.exec(before)
  if (!match) return undefined
  const query = match[2]!
  return { start: before.length - query.length - 1, end: pos, query }
}

/** Targets whose name or detail holds the query, name matches first. */
/** The draft cut where Mods' decorations start and end; overlapping ones: the later wins. */
export function decoratedRuns(text: string, decorations: PromptDecoration[]): { text: string; mark?: PromptDecoration }[] {
  const marks: (PromptDecoration | undefined)[] = Array.from({ length: text.length })
  for (const d of decorations) {
    for (let i = Math.max(0, d.start); i < Math.min(text.length, d.end); i++) marks[i] = d
  }
  const runs: { text: string; mark?: PromptDecoration }[] = []
  for (let i = 0; i < text.length; i++) {
    const last = runs.at(-1)
    if (last && last.mark === marks[i]) last.text += text[i]
    else runs.push({ text: text[i]!, ...(marks[i] && { mark: marks[i] }) })
  }
  return runs
}

/** Only what keeps the text where the box draws it: a background and lines, no weight or slant. */
function decorationStyle(d: PromptDecoration): CSSProperties {
  const color = modColor(d.color)
  const lines = [d.underline && 'underline', d.strikethrough && 'line-through'].filter(Boolean).join(' ')
  return {
    background: modColor(d.backgroundColor) ?? (color && !lines ? `color-mix(in srgb, ${color} 22%, transparent)` : undefined),
    textDecorationLine: lines || undefined,
    textDecorationColor: lines ? (color ?? 'currentColor') : undefined,
    opacity: d.dimColor ? 0.5 : undefined,
  }
}

export function matchTargets(targets: MentionTarget[], query: string): MentionTarget[] {
  const q = query.toLowerCase()
  const inName = targets.filter(x => x.name.toLowerCase().includes(q))
  return [...inName, ...targets.filter(x => !inName.includes(x) && x.detail.toLowerCase().includes(q))]
}

/** Apps whose mention or name holds the query; a typed `codex-app:` prefix is ignored. */
export function matchApps(apps: CodexAppMention[], query: string): CodexAppMention[] {
  const q = query.toLowerCase().replace(/^codex-app:/, '')
  return apps.filter(app => app.mention.includes(q) || app.name.toLowerCase().includes(q))
}

/** Permission mode on the left of the composer row. */
/** What a chat box can do; every field is required so no surface goes without one. */
export type ComposerTools = {
  /** The session's slash commands and skills (`initialize` / `system/init`). */
  commands: SlashCommand[]
  hiddenCommands: string[]
  skills: string[]
  listFiles: (query: string) => Promise<string[]>
  /** The session's enabled ChatGPT apps, offered after `@`. */
  apps: CodexAppMention[]
  /** Prompts already sent to this target, oldest first, for ↑ / ↓. */
  prompts: string[]
  /** The folder's ↑ history, shared with the CLI; undefined where there is none (a temporary chat). */
  history: HistoryScope | undefined
  mode: { mode: string; plan?: boolean; onMode: (mode: string) => void }
  model: {
    model: string | undefined
    effort: string | undefined
    models: ModelOption[]
    onModel: (value: string) => void
    onEffort: (level: string) => void
    heading?: string
    locked?: boolean
    daybreak?: { value: string; onChange: (value: Daybreak) => void }
    contextWindow?: { value: number | null | undefined; onChange: (value: number | null) => void }
  }
}

/** A session's palette and permission mode, the part of {@link ComposerTools} every box in it shares. */
export function chatTools(
  chat: { commands: SlashCommand[]; terminalCommands: string[]; permissionMode?: string; env: { skills?: string[]; planMode?: boolean; codexApps?: CodexAppMention[] } },
  listFiles: (query: string) => Promise<string[]>,
  prompts: string[],
  history: HistoryScope | undefined,
  onMode: (mode: string) => void,
): Omit<ComposerTools, 'model'> {
  return {
    commands: chat.commands,
    hiddenCommands: chat.terminalCommands,
    skills: chat.env.skills ?? [],
    listFiles,
    apps: chat.env.codexApps ?? [],
    prompts,
    history,
    mode: { mode: chat.permissionMode ?? 'default', plan: chat.env.planMode, onMode },
  }
}

/**
 * The chat input used by every conversation: a session, a project's
 * coordinator, a task and an agent in the side panel. `agent` boxes message a
 * subagent, which gets the text as typed (the CLI's agent view does the same),
 * so their palette offers only skills.
 */
export function ChatComposer({
  tools,
  agent,
  extra,
  ...box
}: Omit<Parameters<typeof InputBox>[0], 'start' | 'commands' | 'hiddenCommands' | 'skills' | 'listFiles' | 'apps' | 'prompts' | 'history' | 'onShiftTab' | 'crow'> & {
  tools: ComposerTools
  agent?: boolean
  /** More buttons in the row, after the mode button (the chat's goal). */
  extra?: ReactNode
}) {
  const { mode, model } = tools
  const auto = (modelOption(model.model, model.models) ?? model.models.find(m => m.value === 'default'))?.supportsAutoMode !== false
  return (
    <InputBox
      {...box}
      commands={agent ? agentCommands(tools.commands, tools.skills) : tools.commands}
      hiddenCommands={tools.hiddenCommands}
      skills={tools.skills}
      listFiles={tools.listFiles}
      apps={tools.apps}
      prompts={tools.prompts}
      history={tools.history}
      onShiftTab={() => mode.onMode(nextMode(mode.mode, mode.plan, auto))}
      crow={
        <>
          <ModeButton t={box.t} mode={mode.mode} plan={mode.plan} auto={auto} onMode={mode.onMode} />
          {extra}
          <FootMenu right label={box.t('model')} button={<span className="ml">{modelButtonLabel(model.model, model.effort, model.models, box.t)}</span>}>
            {close => <ModelMenu t={box.t} {...model} close={close} />}
          </FootMenu>
        </>
      }
    />
  )
}

export function ModeButton({
  t,
  mode,
  plan,
  auto,
  onMode,
}: {
  t: T
  mode: string
  plan?: boolean
  auto?: boolean
  onMode: (mode: string) => void
}) {
  const current = modeOf(mode)
  const fullLabel = t(current.labelKey)
  return (
    <FootMenu
      buttonClass="perm"
      buttonProps={{ 'data-mode': current.key, title: fullLabel }}
      button={
        <>
          <span className="pmark" aria-hidden="true">
            {current.mark}
          </span>
          <span className="plabel-full">{fullLabel}</span>
          <span className="plabel-short" aria-hidden="true">
            {t(current.shortKey)}
          </span>
        </>
      }
    >
      {close => <ModeItems t={t} mode={current.key} plan={plan} auto={auto} onMode={onMode} close={close} />}
    </FootMenu>
  )
}

/** Labels of the approval options, numbered like the prototype's dock. */
function approvalOptions(approval: Approval, t: T): { key: ApprovalChoice; label: string; hint?: string }[] {
  // Named for where the answer is kept and what it adds, as the TUI's option says.
  const { rules, directories, mode } = approvalRules(approval)
  const scope = approvalScope(approval)
  const hint = [
    ...rules,
    ...(directories.length ? [t('approvalDirs', { dirs: directories.join(', ') })] : []),
    ...(mode ? [t('approvalMode', { mode: t(modeOf(mode).labelKey) })] : []),
  ].join(', ')
  return [
    { key: 'allow', label: t('allowOnce') },
    ...(approvalUpdates(approval).length
      ? [{ key: 'always' as const, label: t(scope === 'user' ? 'allowUser' : scope === 'project' ? 'allowProject' : 'allowSession'), hint: hint || undefined }]
      : []),
    { key: 'deny', label: t('denyTell') },
  ]
}

export type QuestionDraft = {
  single?: string
  multi?: string[]
  otherChecked?: boolean
  otherText?: string
  notes?: string
}

export function resolveQuestionAnswer(q: AskQuestion, draft?: QuestionDraft): string {
  const custom = (draft?.otherText ?? '').trim()
  if (q.multiSelect) {
    const picked = q.options.map(o => o.label).filter(l => draft?.multi?.includes(l))
    const values = draft?.otherChecked && custom ? [...picked, custom] : picked
    return values.join(', ')
  }
  if (q.options.length === 0) return custom
  if (draft?.single === '__other__') return custom
  if (draft?.single && q.options.some(o => o.label === draft.single)) return draft.single
  return ''
}

export function buildAskQuestionPayload(
  input: Record<string, unknown>,
  questions: AskQuestion[],
  drafts: Record<string, QuestionDraft>,
): ApprovalExtra {
  const origList = Array.isArray(input.questions) ? input.questions : []
  const keyOf = (q: AskQuestion, i: number) => {
    const o = origList[i] as { question?: unknown } | undefined
    return typeof o?.question === 'string' && o.question.trim() ? o.question : q.question
  }
  const answers: Record<string, string> = {}
  const annotations: Record<string, { preview?: string; notes?: string }> = {}
  const parts: string[] = []
  questions.forEach((q, i) => {
    const draft = drafts[q.question]
    const ans = resolveQuestionAnswer(q, draft)
    const key = keyOf(q, i)
    if (ans) answers[key] = ans
    parts.push(questions.length === 1 ? ans : `${q.header || q.question}: ${ans}`)
    const opt = !q.multiSelect && ans && draft?.single !== '__other__' ? q.options.find(o => o.label === ans) : undefined
    const notes = draft?.notes?.trim()
    if (opt?.preview || notes) {
      annotations[key] = { ...(opt?.preview && { preview: opt.preview }), ...(notes && { notes }) }
    }
  })
  const clean = parts.join(' · ').replace(/\s+/g, ' ').trim()
  const limit = questions.length === 1 ? 48 : 56
  const summary = clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean
  return {
    updatedInput: { ...input, answers, ...(Object.keys(annotations).length && { annotations }) },
    ...(summary && { summary }),
  }
}

function dockHandlesKey(dock: HTMLElement | null, target: HTMLElement | null): boolean {
  if (!dock || dock.closest('[hidden]')) return false
  if (target?.closest?.('textarea, input, select, [contenteditable], .sessions, .side, .artview, .dialog, .workspace-files')) return false
  const hit = target?.closest?.('.askdock')
  if (hit && hit !== dock) return false
  const inPv = !!dock.closest('.pv-side')
  if (inPv && !target?.closest?.('.pv-side')) return false
  return inPv || !target?.closest?.('.pv-side') || !document.querySelector('.pv-side .askdock:not([hidden])')
}

function nextPendingStep(questions: AskQuestion[], step: number, drafts: Record<string, QuestionDraft>): number {
  const open = (item: AskQuestion) => !resolveQuestionAnswer(item, drafts[item.question])
  const after = questions.findIndex((item, i) => i > step && open(item))
  return after >= 0 ? after : questions.findIndex((item, i) => i !== step && open(item))
}

function useDockFocus(
  dockRef: { current: HTMLDivElement | null },
  requestId: string,
  selector: string,
  skip?: boolean,
) {
  useEffect(() => {
    if (skip) return
    const active = document.activeElement
    if (!(active instanceof HTMLTextAreaElement) || active.value.trim()) return
    dockRef.current?.querySelector<HTMLElement>(selector)?.focus()
    return () => {
      if (!document.activeElement || document.activeElement === document.body) active.focus()
    }
  }, [requestId, skip])
}

function useDockKey(
  dockRef: { current: HTMLDivElement | null },
  handler: (e: globalThis.KeyboardEvent, target: HTMLElement | null) => void,
  skip?: boolean,
) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    if (skip) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229) return
      const target = e.target as HTMLElement | null
      if (dockHandlesKey(dockRef.current, target)) ref.current(e, target)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [skip])
}

function askMeta(approval: Approval, cwd: string | undefined, more: number, t: T): string {
  const base = [approval.toolName, cwd].filter(Boolean).join(' · ')
  return more > 0 ? `${base} · ${t('moreWaiting', { n: String(more) })}` : base
}

function AskQuestionDock({
  approval,
  questions,
  more,
  cwd,
  t,
  onAnswer,
}: {
  approval: Approval
  questions: AskQuestion[]
  more: number
  cwd?: string
  t: T
  onAnswer: (choice: ApprovalChoice, extra?: ApprovalExtra) => void
}) {
  const [step, setStep] = useState(0)
  const [sel, setSel] = useState(0)
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({})
  const titleId = useId()
  const dockRef = useRef<HTMLDivElement>(null)
  const otherRef = useRef<HTMLTextAreaElement>(null)

  const q = questions[Math.min(step, questions.length - 1)]!
  const multi = !!q.multiSelect
  const hasPreview = !multi && q.options.some(o => !!o.preview)
  const otherIdx = q.options.length
  const rowCount = otherIdx + 1
  const draft = drafts[q.question]
  const currentAnswer = resolveQuestionAnswer(q, draft)
  const allAnswered = questions.every(item => !!resolveQuestionAnswer(item, drafts[item.question]))

  useEffect(() => {
    setStep(0)
    setSel(0)
    setDrafts({})
  }, [approval.requestId])

  useLayoutEffect(() => {
    const el = otherRef.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, 108)}px`
  }, [draft?.otherText, step])

  useDockFocus(dockRef, approval.requestId, questions[0]?.options.length ? '.opt2' : '.aq-in')

  const updateDraft = (patch: Partial<QuestionDraft>): Record<string, QuestionDraft> => {
    const next: Record<string, QuestionDraft> = { ...drafts, [q.question]: { ...drafts[q.question], ...patch } }
    setDrafts(next)
    return next
  }

  const goStep = (next: number) => {
    setStep(next)
    setSel(0)
  }

  const submitAll = (source: Record<string, QuestionDraft>) =>
    onAnswer('allow', buildAskQuestionPayload(approval.input, questions, source))

  const submitOrAdvance = (source: Record<string, QuestionDraft>) => {
    if (!resolveQuestionAnswer(q, source[q.question])) {
      const d = source[q.question]
      if (sel === otherIdx || d?.single === '__other__' || d?.otherChecked || !q.options.length) otherRef.current?.focus()
      return
    }
    const next = nextPendingStep(questions, step, source)
    if (next >= 0) goStep(next)
    else submitAll(source)
  }

  const pickOption = (i: number) => {
    const opt = q.options[i]
    if (!opt) return
    setSel(i)
    if (multi) {
      const cur = draft?.multi ?? []
      updateDraft({ multi: cur.includes(opt.label) ? cur.filter(x => x !== opt.label) : [...cur, opt.label] })
      return
    }
    const next = updateDraft({ single: opt.label })
    if (questions.length === 1 && !hasPreview) submitAll(next)
    else if (!hasPreview && questions.length > 1) {
      const nextStep = nextPendingStep(questions, step, next)
      if (nextStep >= 0) goStep(nextStep)
    }
  }

  const activateOther = (toggle = true) => {
    setSel(otherIdx)
    if (multi) {
      const checked = toggle ? !draft?.otherChecked : true
      updateDraft({ otherChecked: checked })
      if (checked) setTimeout(() => otherRef.current?.focus())
    } else {
      updateDraft({ single: '__other__' })
      setTimeout(() => otherRef.current?.focus())
    }
  }

  const decline = () => {
    onAnswer('deny', { message: 'The user declined to answer the questions.' })
    setTimeout(() => document.querySelector<HTMLTextAreaElement>('.main .cbox textarea, .cbox textarea')?.focus())
  }

  useDockKey(dockRef, (e, target) => {
    if (target?.closest?.('.aq-acts, .askq-tabs') && (e.key === 'Enter' || e.key === ' ')) return
    const n = Number(e.key)
    if (e.key >= '1' && e.key <= '9' && n >= 1 && n <= rowCount) {
      e.preventDefault()
      if (n <= q.options.length) pickOption(n - 1)
      else activateOther(false)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setSel(s => moveSelection(s, e.key === 'ArrowDown' ? 1 : -1, rowCount))
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && questions.length > 1) {
      e.preventDefault()
      goStep(moveSelection(step, e.key === 'ArrowRight' ? 1 : -1, questions.length))
    } else if (e.key === ' ' && multi) {
      e.preventDefault()
      if (sel < q.options.length) pickOption(sel)
      else activateOther(true)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (sel === otherIdx) {
        const active = multi ? !!draft?.otherChecked : draft?.single === '__other__'
        if (active && (draft?.otherText ?? '').trim()) submitOrAdvance(drafts)
        else activateOther(false)
      } else if (multi) {
        if (currentAnswer) submitOrAdvance(drafts)
        else pickOption(sel)
      } else if (hasPreview) {
        const opt = q.options[sel]
        if (opt) submitOrAdvance(updateDraft({ single: opt.label }))
      } else if (questions.length > 1 && allAnswered && draft?.single === q.options[sel]?.label) {
        submitOrAdvance(drafts)
      } else {
        pickOption(sel)
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      decline()
    }
  })

  const onFieldKey =
    (patchFor: (v: string) => Partial<QuestionDraft>, multiLine?: boolean, blurRow?: boolean) =>
    (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'Enter' && (!multiLine || !e.shiftKey)) {
        e.preventDefault()
        submitOrAdvance(updateDraft(patchFor(e.currentTarget.value)))
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.blur()
        if (blurRow) dockRef.current?.querySelector<HTMLElement>('.aq-other')?.focus()
      }
    }

  const previewOpt = hasPreview
    ? (sel < q.options.length ? q.options[sel] : q.options.find(o => o.label === draft?.single) ?? q.options[0])
    : undefined
  const otherSelected = multi ? !!draft?.otherChecked : !q.options.length || draft?.single === '__other__'
  const mark = (on: boolean) => (multi ? (on ? '☑' : '☐') : on ? '●' : '○')
  const otherPatch = (v: string): Partial<QuestionDraft> =>
    multi ? { otherText: v, otherChecked: !!v.trim() } : { single: '__other__', otherText: v }
  const rowProps = (idx: number, chosen: boolean, extra = '') => ({
    className: `opt2${chosen ? ' chosen' : ''}${extra}`,
    role: (multi ? 'checkbox' : 'option') as 'checkbox' | 'option',
    'aria-checked': multi ? chosen : undefined,
    'aria-selected': multi ? undefined : sel === idx,
  })

  return (
    <div className="askdock askq" role="dialog" aria-labelledby={titleId} ref={dockRef}>
      {questions.length > 1 && (
        <div className="askq-tabs" role="tablist">
          {questions.map((item, i) => {
            const done = !!resolveQuestionAnswer(item, drafts[item.question])
            return (
              <button type="button" role="tab" key={item.question} className={`aq-tab${done ? ' done' : ''}`} aria-selected={i === step} onClick={() => goStep(i)}>
                <span className="k">{done ? '✓' : i + 1}</span>
                <span>{item.header || `#${i + 1}`}</span>
              </button>
            )
          })}
        </div>
      )}
      <div className="ahead">
        <div className="aq-hm">
          {questions.length === 1 && q.header && <span className="chip aq-chip">{q.header}</span>}
          <b id={titleId} className="aq-h">{q.question}</b>
          {multi && <span className="aq-hint">{t('aqMulti')}</span>}
        </div>
        <small>{askMeta(approval, cwd, more, t)}</small>
      </div>
      <div className="aq-body">
        <div key={q.question} className="opts2" role={multi ? 'group' : 'listbox'} aria-labelledby={titleId}>
          {q.options.map((opt, i) => {
            const chosen = multi ? (draft?.multi ?? []).includes(opt.label) : draft?.single === opt.label
            return (
              <button type="button" key={opt.label} {...rowProps(i, chosen)} onClick={() => pickOption(i)}>
                <span className="k">{i + 1}</span>
                <span className="aq-mark" aria-hidden="true">{mark(chosen)}</span>
                <span className="aq-txt">
                  <b className="aq-lbl">{opt.label}</b>
                  {opt.description && <span className="aq-desc">{opt.description}</span>}
                </span>
              </button>
            )
          })}
          <div
            {...rowProps(otherIdx, otherSelected, ' aq-other')}
            tabIndex={0}
            onClick={() => activateOther(true)}
            onKeyDown={e => {
              if (e.target !== e.currentTarget) return
              if (e.key === ' ' && multi) {
                e.preventDefault()
                activateOther(true)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                if (otherSelected && (draft?.otherText ?? '').trim()) submitOrAdvance(drafts)
                else activateOther(false)
              }
            }}
          >
            <span className="k">{otherIdx + 1}</span>
            <span className="aq-mark" aria-hidden="true">{mark(multi ? !!draft?.otherChecked : otherSelected)}</span>
            {q.options.length > 0 && <b className="aq-lbl">{t('aqOther')}</b>}
            <textarea
              ref={otherRef}
              rows={1}
              className="aq-in"
              value={draft?.otherText ?? ''}
              placeholder={t('aqOtherPh')}
              aria-label={t('aqOther')}
              onClick={e => e.stopPropagation()}
              onFocus={() => {
                setSel(otherIdx)
                if (!multi && draft?.single !== '__other__') updateDraft({ single: '__other__' })
              }}
              onChange={e => updateDraft(otherPatch(e.target.value))}
              onKeyDown={onFieldKey(otherPatch, true, true)}
            />
          </div>
        </div>
        {hasPreview && (
          <div className="aq-prew">
            {previewOpt?.preview && <pre className="aq-pre">{previewOpt.preview}</pre>}
            <input
              type="text"
              className="aq-notes"
              value={draft?.notes ?? ''}
              placeholder={t('aqNotesPh')}
              aria-label={t('aqNotesPh')}
              onChange={e => updateDraft({ notes: e.target.value })}
              onKeyDown={onFieldKey(v => ({ notes: v }))}
            />
          </div>
        )}
      </div>
      <div className="aq-foot">
        <span className="afoot">{t('askKeys', { n: String(Math.min(rowCount, 9)) })}</span>
        <div className="aq-acts">
          <button type="button" className="btn aq-skip" onClick={decline}>
            {t('aqSkip')}
          </button>
          {questions.length > 1 && step > 0 && (
            <button type="button" className="btn" onClick={() => goStep(step - 1)}>
              {t('back')}
            </button>
          )}
          <button
            type="button"
            className="btn primary aq-sub"
            disabled={allAnswered || questions.length === 1 ? !allAnswered : !currentAnswer}
            onClick={() => (allAnswered ? submitAll(drafts) : submitOrAdvance(drafts))}
          >
            {allAnswered || questions.length === 1 ? t('aqSub') : t('aqNext')}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * The pending approval, docked above the input box: one at a time, the rest
 * counted. Number keys, ↑↓ and Enter answer it, Esc denies, unless focus is in
 * an input or a side panel.
 */
export function AskDock({
  approval,
  more,
  cwd,
  t,
  questionsOverride,
  onAnswer,
}: {
  approval: Approval
  more: number
  cwd?: string
  t: T
  questionsOverride?: unknown
  onAnswer: (choice: ApprovalChoice, extra?: ApprovalExtra) => void
}) {
  const askQuestions =
    approval.toolName === 'AskUserQuestion'
      ? parseAskQuestions(
          Array.isArray(questionsOverride) && questionsOverride.length ? { questions: questionsOverride } : approval.input,
        )
      : []
  const isAsk = askQuestions.length > 0
  const options = approvalOptions(approval, t)
  const [sel, setSel] = useState(0)
  const titleId = useId()
  const dockRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!isAsk) setSel(0)
  }, [approval.requestId, isAsk])
  useDockFocus(dockRef, approval.requestId, '.opt2', isAsk)
  useDockKey(
    dockRef,
    e => {
      const n = Number(e.key)
      if (n >= 1 && n <= options.length) {
        e.preventDefault()
        onAnswer(options[n - 1]!.key)
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSel(s => moveSelection(s, e.key === 'ArrowDown' ? 1 : -1, options.length))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        onAnswer(options[sel]!.key)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        onAnswer('deny')
      }
    },
    isAsk,
  )
  if (isAsk) {
    return (
      <AskQuestionDock
        approval={approval}
        questions={askQuestions}
        more={more}
        cwd={cwd}
        t={t}
        onAnswer={onAnswer}
      />
    )
  }
  const summary = approvalText(approval.toolName, JSON.stringify(approval.input))
  return (
    <div className="askdock" role="dialog" aria-labelledby={titleId} ref={dockRef}>
      <div className="ahead">
        <b id={titleId}>
          {approval.toolName === 'Bash'
            ? t('wantsToRunCommand')
            : t('wantsToUse', { tool: approval.toolName })}
        </b>
        <small>{askMeta(approval, cwd, more, t)}</small>
      </div>
      {summary && <code>{summary}</code>}
      <div className="opts2" role="listbox" aria-label={approval.toolName}>
        {options.map((o, i) => (
          <button
            type="button"
            key={o.key}
            className="opt2"
            role="option"
            aria-selected={i === sel}
            onClick={() => onAnswer(o.key)}
          >
            <span className="k">{i + 1}</span>
            {o.label}
            {o.hint && <small className="mono">{o.hint}</small>}
          </button>
        ))}
      </div>
      <div className="afoot">
        <span>{t('askKeys', { n: String(options.length) })}</span>
      </div>
    </div>
  )
}

const TODO_MARK: Record<string, string> = { completed: '✓', in_progress: '◼', pending: '☐' }

/** The running todo; between todos the next one, as the CLI's `Next:` line; `All done` only once all are. */
export function pinText(t: T, todos: Todo[]): string {
  const current = todos.find(x => x.status === 'in_progress')
  if (current) return current.activeForm ?? current.content
  const next = todos.find(x => x.status !== 'completed')
  return next ? t('todoNext', { task: next.content }) : t('allDone')
}

/** The todo pin above the input box: `待办 2/5 · 正在…`, unfolding into the list. */
export function Pins({ t, todos }: { t: T; todos: Todo[] }) {
  const [open, setOpen] = useState(false)
  if (!todos.length) return null
  const done = todos.filter(x => x.status === 'completed').length
  return (
    <div className="pins">
      <div className="pin">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="pmark">☰</span>
          <b>{t('todosPin', { done: String(done), total: String(todos.length) })}</b>
          <span className="ptxt">{pinText(t, todos)}</span>
        </button>
        {open && (
          <div className="pbody">
            {todos.map((x, i) => (
              <div className={`todo-i ${x.status}`} key={i}>
                <span>{TODO_MARK[x.status] ?? '☐'}</span>
                <span>{x.content}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

const minutesSince = (at: number | undefined) =>
  `${Math.max(1, Math.round((Date.now() - (at ?? Date.now())) / 60_000))}m`

/** `◎ 目标 · N 次检查` left of the model button, with the goal, its checks and "clear". */
export function GoalMenu({ t, goal, onClear }: { t: T; goal: Goal; onClear: () => void }) {
  return (
    <FootMenu
      right
      wrapId="goal-wrap"
      buttonClass="goal"
      menuClass="pop footmenu goalmenu"
      button={
        <>
          <span className="pmark" aria-hidden="true">
            ◎
          </span>
          <span id="goal-label">
            {t('goalLabel')}
            {goal.iterations > 0 && <span className="gl-n"> · {t('nChecks', { n: String(goal.iterations) })}</span>}
          </span>
        </>
      }
    >
      {close => (
        <>
          <div className="mh">{t('goalLabel')}</div>
          <div className="gp">{goal.condition}</div>
          <div className="gm">{t('goalRan', { time: minutesSince(goal.setAt), n: String(goal.iterations) })}</div>
          {goal.checks.length > 0 && (
            <ol>
              {goal.checks.map((reason, i) => (
                <li key={i}>{t('goalCheckFailed', { reason })}</li>
              ))}
            </ol>
          )}
          <div className="btns">
            <button
              className="btn"
              type="button"
              onClick={() => {
                close()
                onClear()
              }}
            >
              {t('clearGoal')}
            </button>
          </div>
        </>
      )}
    </FootMenu>
  )
}

/** `76k` / `1.2M` */
export function shortTokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : `${Math.round(n / 1000)}k`
}

const CTX_COLORS = { system: '#8a8a8a', tools: '#3b6fd8', messages: '#d97757' }

/** The meta row's `38% 上下文` chip and its `#ctxpop` breakdown with `/compact`. */
export function ContextChip({
  t,
  percent,
  context,
  onOpen,
  onCompact,
  compactDisabled,
  onInspect,
}: {
  t: T
  percent: number
  context?: ContextUsage
  onOpen: () => void
  onCompact?: () => void
  compactDisabled?: boolean
  onInspect?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number }>()
  const chip = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = pop.current
    const anchor = chip.current
    if (!open || !el || !anchor) return
    const update = () => {
      const r = anchor.getBoundingClientRect()
      const left = Math.max(16, Math.min(r.left, window.innerWidth - el.offsetWidth - 16))
      setPos({ top: r.bottom + 6, left })
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [open])
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (!pop.current?.contains(target) && !chip.current?.contains(target)) setOpen(false)
    }
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  const pct = Math.round(percent)
  const width = (n: number) => `${context ? Math.min(100, (n / context.max) * 100) : 0}%`
  const popEl = open ? (
    <div
      ref={pop}
      className="ctxpop"
      id="ctxpop"
      role="dialog"
      aria-label={t('contextChip')}
      style={pos ? { position: 'fixed', top: pos.top, left: pos.left } : { position: 'fixed', visibility: 'hidden' }}
    >
      <b>
        {t('contextChip')} <span>{pct}%</span>
        {context && (
          <>
            {' · '}
            <span className="mono">{shortTokens(context.total)}</span> / {shortTokens(context.max)}
          </>
        )}
      </b>
      {context && (
        <>
          <div className="ctxmeter">
            <i style={{ width: width(context.system), background: CTX_COLORS.system }} />
            <i style={{ width: width(context.tools), background: CTX_COLORS.tools }} />
            <i style={{ width: width(context.messages), background: CTX_COLORS.messages }} />
            {context.autoCompact && context.threshold !== undefined && (
              <span className="th" style={{ left: width(context.threshold) }} title={t('ctxThreshold')} />
            )}
          </div>
          <div className="ctxlegend">
            {(['system', 'tools', 'messages'] as const).map(k => (
              <span key={k} style={{ display: 'contents' }}>
                <span className="sw" style={{ background: CTX_COLORS[k] }} />
                <span>{t(k === 'system' ? 'ctxSystem' : k === 'tools' ? 'ctxTools' : 'ctxMessages')}</span>
                <span className="mono">{shortTokens(context[k])}</span>
              </span>
            ))}
          </div>
          <span className="note">
            {context.autoCompact && context.threshold !== undefined
              ? t('ctxNote', { n: shortTokens(context.max - context.threshold) })
              : t('ctxNoAuto')}
          </span>
        </>
      )}
      {(onCompact || onInspect) && (
        <span className="cm-row" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {onCompact && (
            <button
              className="btn primary"
              type="button"
              id="do-compact"
              disabled={compactDisabled}
              onClick={() => {
                setOpen(false)
                onCompact()
              }}
            >
              {t('compactNow')}
            </button>
          )}
          {onInspect && (
            <button
              className="btn"
              type="button"
              id="inspect-context"
              onClick={() => {
                setOpen(false)
                onInspect()
              }}
            >
              {t('ctxAnalyzeBtn')}
            </button>
          )}
        </span>
      )}
    </div>
  ) : null
  return (
    <>
      <button
        ref={chip}
        className="chip"
        type="button"
        id="ctx-chip"
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen()
          setOpen(!open)
        }}
      >
        <span id="ctx">{pct}%</span> {t('contextChip')}
      </button>
      {popEl && (typeof document !== 'undefined' ? createPortal(popEl, document.body) : popEl)}
    </>
  )
}
