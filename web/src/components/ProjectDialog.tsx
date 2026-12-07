import { type FormEvent, useState } from 'react'
import { createProject, NeedsTrustError, patchProject, type Project } from '../api'
import { tilde } from '../files'
import type { ModelOption } from '../protocol'
import { effortChoices, isValidCustomModel, shownModels } from './Composer'
import { Dialog } from './Dialog'
import { configSummary, useProfiles } from './SessionConfig'
import { canPickDirectory, FootMenu, pickDirectory, type T } from './ui'

/** The task default model choices; null inherits the coordinator's model (CLAUDE_CODE_SUBAGENT_MODEL unset). */
export const WORKER_MODELS: { value: string | null; label: string }[] = [
  { value: null, label: '' },
  { value: 'opus', label: 'Opus 5.5' },
  { value: 'sonnet', label: 'Sonnet 5.5' },
  { value: 'haiku', label: 'Haiku 5.5' },
]

/**
 * The task model choices: inherit, then the models the sessions report (discovered gateway and
 * provider models included), or the built-in three before any session has reported; the saved
 * value stays listed even when the list no longer has it.
 */
export function workerModelChoices(models: ModelOption[], current: string | null): { value: string | null; label: string }[] {
  const listed = models.filter(m => m.value !== 'default').map(m => ({ value: m.value as string | null, label: m.displayName }))
  const choices = [WORKER_MODELS[0]!, ...(listed.length ? listed : WORKER_MODELS.slice(1))]
  return current && !choices.some(c => c.value === current) ? [...choices, { value: current, label: current }] : choices
}

/**
 * The task default menu: its model rows before "More models", how many that hides, and the effort
 * row (null is inherit). Inherit means the coordinator's model, so that model stays listed and its
 * effort levels are offered.
 */
export function taskDefaultMenu(
  models: ModelOption[],
  workerModel: string | null,
  workerEffort: string | null,
  inheritModel: string | undefined,
  expanded: boolean,
  query = '',
): { shown: { value: string | null; label: string }[]; hidden: number; efforts: (string | null)[] } {
  const choices = workerModelChoices(models, workerModel)
  const listed = models.filter(m => m.value !== 'default')
  const picked = workerModel ?? inheritModel
  const trimmed = query.trim().toLowerCase()
  if (trimmed) {
    const tokens = trimmed.split(/\s+/).filter(Boolean)
    const byValue = new Map(listed.map(m => [m.value, m]))
    const shown = choices.filter(c => {
      if (c.value === null) return false
      const meta = byValue.get(c.value)
      const haystack = [c.label, c.value, meta?.resolvedModel ?? '', meta?.description ?? '']
        .join(' ')
        .toLowerCase()
      return tokens.every(token => haystack.includes(token))
    })
    return {
      shown,
      hidden: 0,
      efforts: [null, ...effortChoices(picked, models, workerEffort ?? undefined)],
    }
  }
  const shownValues = new Set(shownModels(listed, picked, expanded).map(m => m.value))
  const shown = choices.filter(c => c.value === null || !listed.length || shownValues.has(c.value) || c.value === workerModel)
  return {
    shown,
    hidden: choices.length - shown.length,
    efforts: [null, ...effortChoices(picked, models, workerEffort ?? undefined)],
  }
}

function WorkerModelMenu({
  t,
  models,
  workerModel,
  workerEffort,
  inheritModel,
  onModel,
  onEffort,
  close,
}: {
  t: T
  models: ModelOption[]
  workerModel: string | null
  workerEffort: string | null
  inheritModel: string | undefined
  onModel: (value: string | null) => void
  onEffort: (level: string | null) => void
  close: () => void
}) {
  const [moreModels, setMoreModels] = useState(false)
  const [query, setQuery] = useState('')
  const [customModel, setCustomModel] = useState(workerModel ?? '')
  const trimmedQuery = query.trim()
  const menu = taskDefaultMenu(models, workerModel, workerEffort, inheritModel, moreModels, trimmedQuery)
  const canQuickUseCustom =
    Boolean(trimmedQuery) &&
    isValidCustomModel(trimmedQuery) &&
    !models.some(m => m.value === trimmedQuery) &&
    workerModel !== trimmedQuery
  const trimmedCustom = customModel.trim()
  const applyCustom = (value: string) => {
    if (!isValidCustomModel(value)) return
    onModel(value)
    close()
  }
  return (
    <>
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
            e.preventDefault()
            if (menu.shown.length > 0) {
              onModel(menu.shown[0]!.value)
              close()
            } else if (canQuickUseCustom) {
              applyCustom(trimmedQuery)
            }
          }
        }}
      />
      <div className="mm-list">
        {menu.shown.length === 0 && trimmedQuery ? (
          <div className="mm-empty">{t('noModelsMatch', { q: trimmedQuery })}</div>
        ) : (
          menu.shown.map(m => (
            <button
              type="button"
              role="menuitemradio"
              key={m.value ?? ''}
              aria-checked={workerModel === m.value}
              onClick={() => {
                onModel(m.value)
                close()
              }}
            >
              <span className="mm-name">{m.label || t('inheritModel')}</span>
            </button>
          ))
        )}
        {canQuickUseCustom && (
          <button
            type="button"
            role="menuitemradio"
            className="mm-custom-pick"
            aria-checked="false"
            onClick={() => applyCustom(trimmedQuery)}
          >
            <span className="mm-name">{t('useCustomModel', { model: trimmedQuery })}</span>
          </button>
        )}
        {menu.hidden > 0 && (
          <button type="button" className="mm-more" onClick={() => setMoreModels(true)}>
            {t('moreModels', { n: String(menu.hidden) })} <span aria-hidden="true">›</span>
          </button>
        )}
      </div>
      <div className="mm-custom">
        <input
          className="mm-custom-input"
          placeholder={t('customModelPlaceholder')}
          aria-label={t('customModel')}
          autoComplete="off"
          value={customModel}
          onChange={e => setCustomModel(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && isValidCustomModel(trimmedCustom)) {
              e.preventDefault()
              applyCustom(trimmedCustom)
            }
          }}
        />
        <button
          type="button"
          className="mm-custom-btn"
          disabled={!isValidCustomModel(trimmedCustom)}
          onClick={() => applyCustom(trimmedCustom)}
        >
          {t('customModelUse')}
        </button>
      </div>
      <div className="mm-effort">
        <div className="mh">{t('effort')}</div>
        <div className="seg" role="radiogroup" aria-label={t('effort')}>
          {menu.efforts.map(level => (
            <button
              type="button"
              role="radio"
              key={level ?? ''}
              aria-checked={workerEffort === level}
              onClick={() => onEffort(level)}
            >
              {level ?? t('inheritModel')}
            </button>
          ))}
        </div>
      </div>
    </>
  )
}

/** New project (no `project`) or its settings: the prototype's `pjForm`. */
export function ProjectDialog({
  t,
  project,
  workspace,
  models,
  inheritModel,
  onSaved,
  onClose,
}: {
  t: T
  project?: Project
  workspace?: string
  models: ModelOption[]
  /** The coordinator's model, which "inherit" means: its row stays listed and its effort levels are offered. */
  inheritModel?: string
  onSaved: (project: Project) => void
  onClose: () => void
}) {
  const [name, setName] = useState(project?.name ?? '')
  const [cwd, setCwd] = useState(() => tilde(workspace ?? '~'))
  const [instructions, setInstructions] = useState(project?.instructions ?? '')
  const [workerModel, setWorkerModel] = useState<string | null>(project?.worker_model ?? null)
  const choices = workerModelChoices(models, workerModel)
  const [workerEffort, setWorkerEffort] = useState<string | null>(project?.worker_effort ?? null)
  const { profiles } = useProfiles()
  const [profileId, setProfileId] = useState<string | null>(project?.coordinator_profile_id ?? null)
  const profile = profiles?.find(p => p.id === profileId)
  const [trustDir, setTrustDir] = useState<string>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const save = async (trust = false) => {
    if (!name.trim() || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const fields = {
        name: name.trim(),
        instructions: instructions.trim(),
        worker_model: workerModel,
        worker_effort: workerEffort,
        // Not sent before the profiles load, or while it names a deleted one.
        ...(profiles && { coordinator_profile_id: profile ? profileId : null }),
      }
      onSaved(
        project
          ? await patchProject(project.id, fields)
          : await createProject({ ...fields, cwd: cwd.trim(), ...(trust && { trust }) }),
      )
    } catch (err) {
      if (err instanceof NeedsTrustError) setTrustDir(err.directory)
      else setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void save()
  }
  return (
    <Dialog t={t} title={project ? t('projectSettings') : t('newProject')} onClose={onClose}>
      <form className="pjform" id="pj-form" onSubmit={submit}>
        <div className="setrow">
          <div>
            <b>{t('projectName')}</b>
          </div>
          <input
            id="pj-name"
            value={name}
            required
            autoFocus={!project}
            style={{ width: 240 }}
            aria-label={t('projectName')}
            onChange={e => setName(e.target.value)}
          />
        </div>
        <div className="setrow">
          <div>
            <b>{t('projectFolder')}</b>
            <small>{t('projectFolderHint')}</small>
          </div>
          {project ? (
            <span className="mono pj-cwd">{tilde(project.cwd)}</span>
          ) : (
            <div className="pj-path-row">
              <input
                id="pj-path"
                className="mono"
                value={cwd}
                required
                style={{ width: canPickDirectory() ? 190 : 240 }}
                aria-label={t('projectFolder')}
                onChange={e => {
                  setCwd(e.target.value)
                  setTrustDir(undefined)
                }}
              />
              {canPickDirectory() && (
                <button
                  type="button"
                  className="btn"
                  data-pick-dir
                  onClick={() => {
                    const initial = cwd.trim().startsWith('~') ? workspace : cwd.trim() || workspace
                    void pickDirectory(initial).then(dir => {
                      if (!dir) return
                      setCwd(dir)
                      setTrustDir(undefined)
                    })
                  }}
                >
                  {t('browseFolder')}
                </button>
              )}
            </div>
          )}
        </div>
        <div className="setrow col">
          <div>
            <b>{t('projectInstructions')}</b>
            <small>{t('projectInstructionsHint')}</small>
          </div>
          <textarea
            id="pj-instr"
            value={instructions}
            aria-label={t('projectInstructions')}
            onChange={e => setInstructions(e.target.value)}
          />
        </div>
        <div className="setrow">
          <div>
            <b>{t('workerModel')}</b>
            <small>{t('workerModelHint')}</small>
          </div>
          <FootMenu
            right
            fixed
            label={t('workerModel')}
            buttonClass="pj-model"
            button={
              <>
                {choices.find(c => c.value === workerModel)?.label || workerModel || t('inheritModel')}
                {workerEffort && ` · ${workerEffort}`} <span aria-hidden="true">▾</span>
              </>
            }
          >
            {close => (
              <WorkerModelMenu
                t={t}
                models={models}
                workerModel={workerModel}
                workerEffort={workerEffort}
                inheritModel={inheritModel}
                onModel={setWorkerModel}
                onEffort={setWorkerEffort}
                close={close}
              />
            )}
          </FootMenu>
        </div>
        <div className="setrow">
          <div>
            <b>{t('coordinatorProfile')}</b>
            <small>
              {t('coordinatorProfileHint')} {profile && `(${configSummary(t, profile.config)})`}
            </small>
          </div>
          <select
            id="pj-profile"
            aria-label={t('coordinatorProfile')}
            value={profile ? profile.id : ''}
            disabled={!profiles}
            onChange={e => setProfileId(e.target.value || null)}
          >
            <option value="">{t('noProfile')}</option>
            {profiles?.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        {trustDir && (
          <div className="gate" role="alertdialog" aria-label={t('trustTitle')}>
            <b>{t('trustTitle')}</b>
            <span className="note">{t('trustNote', { dir: tilde(trustDir) })}</span>
            <div className="gopts">
              <button className="btn primary" type="button" onClick={() => void save(true)}>
                {t('trustAccept')}
              </button>
              <button className="btn" type="button" onClick={() => setTrustDir(undefined)}>
                {t('cancel')}
              </button>
            </div>
          </div>
        )}
        {error && (
          <p className="note" role="alert">
            {error}
          </p>
        )}
        <div className="btns">
          <button className="btn primary" type="submit" disabled={busy}>
            {project ? t('save') : t('createProject')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
