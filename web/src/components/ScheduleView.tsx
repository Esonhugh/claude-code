import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  type ScheduleItem,
  type ScheduleTarget,
  updateSchedule,
} from '../api'
import { tilde } from '../files'
import type { Lang } from '../i18n'
import { Dialog } from './Dialog'
import { BriefcaseIcon, ClockIcon, FolderIcon } from './Icons'
import { canPickDirectory, pickDirectory, type T } from './ui'

const CUSTOM_TARGET_VALUE = '__custom__'

const LOCALES: Record<Lang, string> = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', en: 'en-US' }

const PRESETS: { cron: string; key: 'schedPresetHourly' | 'schedPresetDaily' | 'schedPresetWeekdays' | 'schedPresetWeekly' }[] = [
  { cron: '0 * * * *', key: 'schedPresetHourly' },
  { cron: '0 9 * * *', key: 'schedPresetDaily' },
  { cron: '0 9 * * 1-5', key: 'schedPresetWeekdays' },
  { cron: '0 9 * * 1', key: 'schedPresetWeekly' },
]

function formatWhen(ts: number | null | undefined, lang: Lang): string {
  if (!ts) return '—'
  return new Intl.DateTimeFormat(LOCALES[lang], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(ts)
}

/**
 * Full-canvas Schedule view (#1807): lists, creates, edits, runs, and deletes
 * cron tasks stored in `<workspace>/.claude/scheduled_tasks.json`.
 */
export function ScheduleView({
  t,
  lang,
  workspace,
  menuButton,
  onRunNow,
  onCountChange,
}: {
  t: T
  lang: Lang
  workspace?: string
  menuButton?: ReactNode
  onRunNow: (item: ScheduleItem) => void
  onCountChange?: (count: number) => void
}) {
  const [schedules, setSchedules] = useState<ScheduleItem[] | null>(null)
  const [targets, setTargets] = useState<ScheduleTarget[]>([])
  const [filterCwd, setFilterCwd] = useState<string>('')
  const [error, setError] = useState<string>()
  const [flashText, setFlashText] = useState<string>()
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [editing, setEditing] = useState<'new' | ScheduleItem | null>(null)
  const [formCwd, setFormCwd] = useState('')
  const [customDir, setCustomDir] = useState(false)
  const [formCron, setFormCron] = useState('0 9 * * 1-5')
  const [formPrompt, setFormPrompt] = useState('')
  const [formRecurring, setFormRecurring] = useState(true)
  const [formError, setFormError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [needsTrust, setNeedsTrust] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const flash = (msg: string) => {
    setFlashText(msg)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setFlashText(undefined), 2400)
  }

  const refresh = useCallback(async () => {
    try {
      const data = await listSchedules()
      setSchedules(data.schedules)
      setTargets(data.targets)
      setError(undefined)
      onCountChange?.(data.schedules.length)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSchedules([])
    }
  }, [onCountChange])

  useEffect(() => {
    void refresh()
    return () => clearTimeout(timer.current)
  }, [refresh])

  const openCreate = () => {
    setEditing('new')
    setFormCwd(filterCwd || targets[0]?.cwd || workspace || '')
    setCustomDir(false)
    setFormCron('0 9 * * 1-5')
    setFormPrompt('')
    setFormRecurring(true)
    setFormError(undefined)
    setNeedsTrust(null)
  }

  const openEdit = (item: ScheduleItem) => {
    setEditing(item)
    setFormCwd(item.cwd)
    setFormCron(item.cron)
    setFormPrompt(item.prompt)
    setFormRecurring(item.recurring)
    setFormError(undefined)
    setNeedsTrust(null)
  }

  const submitForm = async (e?: FormEvent, trust = false) => {
    e?.preventDefault()
    if (saving || !editing) return
    setSaving(true)
    setFormError(undefined)
    try {
      if (editing === 'new') {
        const res = await createSchedule({
          cwd: formCwd.trim() || workspace,
          cron: formCron.trim(),
          prompt: formPrompt.trim(),
          recurring: formRecurring,
          ...(trust && { trust: true }),
        })
        if ('needsTrust' in res) {
          setNeedsTrust(res.needsTrust)
          return
        }
      } else {
        await updateSchedule(editing.id, {
          cwd: editing.cwd,
          cron: formCron.trim(),
          prompt: formPrompt.trim(),
          recurring: formRecurring,
          ...(trust && { trust: true }),
        })
      }
      setEditing(null)
      setNeedsTrust(null)
      flash(t('schedSaved'))
      await refresh()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (item: ScheduleItem) => {
    try {
      await deleteSchedule(item.id, item.cwd)
      setConfirmDelete(null)
      flash(t('schedDeleted'))
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const shown = (schedules ?? []).filter(s => !filterCwd || s.cwd === filterCwd)

  return (
    <section className="wb-view sched-view" aria-label={t('navSchedule')}>
      <div className="sched-inner">
        <header className="sched-head">
          <div className="sched-title-row">
            {menuButton}
            <div>
              <h1>{t('navSchedule')}</h1>
              <p className="note">{t('schedSubtitle')}</p>
            </div>
          </div>
          <div className="sched-actions">
            {targets.length > 1 && (
              <select
                className="sched-filter"
                aria-label={t('schedTarget')}
                value={filterCwd}
                onChange={e => setFilterCwd(e.target.value)}
              >
                <option value="">{t('schedAllTargets')}</option>
                {targets.map(tg => (
                  <option key={tg.cwd} value={tg.cwd}>
                    {tg.projectName ? `${tg.projectName} · ${tilde(tg.cwd)}` : tilde(tg.cwd)}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className="btn primary sched-new-btn" onClick={openCreate}>
              + {t('schedNew')}
            </button>
          </div>
        </header>

        {error && (
          <div className="err" role="alert">
            {error}
          </div>
        )}

        {schedules === null ? (
          <p className="note">{t('loading')}</p>
        ) : shown.length === 0 ? (
          <div className="sched-empty">
            <span className="sched-empty-ico">
              <ClockIcon size={24} />
            </span>
            <h3>{t('schedEmpty')}</h3>
            <p className="note">{t('schedEmptyHint')}</p>
            <button type="button" className="btn primary" onClick={openCreate}>
              + {t('schedNew')}
            </button>
          </div>
        ) : (
          <div className="sched-list">
            {shown.map(item => (
              <article className="sched-card" key={`${item.cwd}:${item.id}`}>
                <div className="sched-card-main">
                  <div className="sched-card-top">
                    <span className="sched-prompt">{item.prompt}</span>
                    <div className="sched-badges">
                      <span className={`sched-pill${item.recurring ? ' recurring' : ''}`}>
                        {item.recurring ? t('schedRecurring') : t('schedOneShot')}
                      </span>
                      {item.permanent && <span className="sched-pill">{t('schedBuiltin')}</span>}
                    </div>
                  </div>
                  <div className="sched-card-meta">
                    <code className="sched-cron mono">{item.cron}</code>
                    <span>{item.human}</span>
                    <span className="sched-loc" title={item.cwd}>
                      {item.projectName ? <BriefcaseIcon size={12} /> : <FolderIcon size={12} />}
                      <span>{item.projectName ?? tilde(item.cwd)}</span>
                    </span>
                    {item.nextRunAt && <span>{t('schedNextRun', { time: formatWhen(item.nextRunAt, lang) })}</span>}
                    {item.lastFiredAt && <span>{t('schedLastRun', { time: formatWhen(item.lastFiredAt, lang) })}</span>}
                  </div>
                </div>
                <div className="sched-card-ops">
                  <button type="button" className="btn" onClick={() => onRunNow(item)}>
                    {t('schedRunNow')}
                  </button>
                  {!item.permanent && (
                    <button type="button" className="btn" onClick={() => openEdit(item)}>
                      {t('edit')}
                    </button>
                  )}
                  {!item.permanent &&
                    (confirmDelete === `${item.cwd}:${item.id}` ? (
                      <>
                        <button type="button" className="btn danger" onClick={() => void handleDelete(item)}>
                          {t('deleteLabel')}
                        </button>
                        <button type="button" className="btn" onClick={() => setConfirmDelete(null)}>
                          {t('cancel')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn"
                        aria-label={t('deleteLabel')}
                        onClick={() => setConfirmDelete(`${item.cwd}:${item.id}`)}
                      >
                        {t('deleteLabel')}
                      </button>
                    ))}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {editing && (
        <Dialog
          t={t}
          title={editing === 'new' ? t('schedNew') : t('schedEdit')}
          onClose={() => {
            setEditing(null)
            setNeedsTrust(null)
          }}
        >
          <form className="sched-form" onSubmit={e => void submitForm(e)}>
            {editing === 'new' && (
              <label className="field">
                <span>{t('schedTarget')}</span>
                <div className="sched-dir-row">
                  {targets.length > 0 ? (
                    <select
                      value={customDir ? CUSTOM_TARGET_VALUE : formCwd}
                      onChange={e => {
                        if (e.target.value === CUSTOM_TARGET_VALUE) {
                          setCustomDir(true)
                          setFormCwd('')
                        } else {
                          setCustomDir(false)
                          setFormCwd(e.target.value)
                        }
                      }}
                    >
                      {targets.map(tg => (
                        <option key={tg.cwd} value={tg.cwd}>
                          {tg.projectName ? `${tg.projectName} (${tilde(tg.cwd)})` : tilde(tg.cwd)}
                        </option>
                      ))}
                      {!customDir && formCwd && !targets.some(tg => tg.cwd === formCwd) && (
                        <option value={formCwd}>{tilde(formCwd)}</option>
                      )}
                      {!canPickDirectory() && (
                        <option value={CUSTOM_TARGET_VALUE}>{t('schedCustomFolder')}</option>
                      )}
                    </select>
                  ) : (
                    <input value={formCwd} onChange={e => setFormCwd(e.target.value)} placeholder={workspace ?? ''} />
                  )}
                  {canPickDirectory() && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void pickDirectory(formCwd || workspace).then(dir => {
                          if (dir) {
                            setCustomDir(false)
                            setFormCwd(dir)
                          }
                        })
                      }
                    >
                      {t('browseFolder')}
                    </button>
                  )}
                </div>
                {targets.length > 0 && customDir && !canPickDirectory() && (
                  <input
                    className="mono"
                    value={formCwd}
                    onChange={e => setFormCwd(e.target.value)}
                    placeholder={workspace ?? ''}
                    aria-label={t('schedCustomFolder')}
                    required
                  />
                )}
              </label>
            )}

            <label className="field">
              <span>{t('schedCron')}</span>
              <input
                className="mono"
                value={formCron}
                onChange={e => setFormCron(e.target.value)}
                placeholder="0 9 * * 1-5"
                required
              />
              <div className="sched-presets">
                {PRESETS.map(p => (
                  <button
                    key={p.cron}
                    type="button"
                    className={`sched-preset${formCron.trim() === p.cron ? ' on' : ''}`}
                    onClick={() => setFormCron(p.cron)}
                  >
                    {t(p.key)}
                  </button>
                ))}
              </div>
            </label>

            <label className="field">
              <span>{t('schedPrompt')}</span>
              <textarea
                rows={4}
                value={formPrompt}
                onChange={e => setFormPrompt(e.target.value)}
                placeholder={t('schedPromptPh')}
                required
              />
            </label>

            <label className="sched-check">
              <input
                type="checkbox"
                checked={formRecurring}
                onChange={e => setFormRecurring(e.target.checked)}
              />
              <span>{formRecurring ? t('schedRecurring') : t('schedOneShot')}</span>
            </label>

            {formError && (
              <div className="err" role="alert">
                {formError}
              </div>
            )}

            {needsTrust && (
              <div className="sched-trust">
                <p className="note">{t('trustNote', { dir: tilde(needsTrust) })}</p>
                <button type="button" className="btn primary" disabled={saving} onClick={() => void submitForm(undefined, true)}>
                  {t('trustAccept')}
                </button>
              </div>
            )}

            <div className="btns">
              <button type="button" className="btn" onClick={() => setEditing(null)}>
                {t('cancel')}
              </button>
              <button type="submit" className="btn primary" disabled={saving || !formPrompt.trim() || !formCron.trim()}>
                {t('save')}
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {flashText &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="flash" role="status" aria-live="polite">
            {flashText}
          </div>,
          document.body,
        )}
    </section>
  )
}
