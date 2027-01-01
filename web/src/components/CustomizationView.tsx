import { type ReactNode, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Lang } from '../i18n'
import { ChannelsBody, McpBody, ModsBody, PluginsBody } from './ExtensionDialogs'
import type { Control, ExtProps } from './extShared'
import { HooksBody } from './HooksDialog'
import { BrainIcon, HookIcon, PlugIcon, PuzzleIcon, RadioIcon, SlidersIcon, SparklesIcon } from './Icons'
import { MemoryBody } from './MemoryDialog'
import { SkillsBody } from './SkillsDialog'
import type { T } from './ui'
import { zh } from './zhText'

export const CUSTOMIZATION_TABS = ['plugins', 'mcp', 'skills', 'hooks', 'mods', 'channels', 'memory'] as const
export type CustomizationTab = (typeof CUSTOMIZATION_TABS)[number]

export function isCustomizationTab(value: string | undefined): value is CustomizationTab {
  return !!value && (CUSTOMIZATION_TABS as readonly string[]).includes(value)
}

type TabMeta = {
  id: CustomizationTab
  label: (t: T) => string
  desc: (t: T) => string
  icon: () => ReactNode
}

const TAB_META: TabMeta[] = [
  { id: 'plugins', label: t => t('plugins'), desc: t => t('custDescPlugins'), icon: () => <PuzzleIcon size={15} /> },
  { id: 'mcp', label: () => 'MCP', desc: t => t('custDescMcp'), icon: () => <PlugIcon size={15} /> },
  { id: 'skills', label: () => 'Skills', desc: t => t('custDescSkills'), icon: () => <SparklesIcon size={15} /> },
  { id: 'hooks', label: () => 'Hooks', desc: t => t('custDescHooks'), icon: () => <HookIcon size={15} /> },
  { id: 'mods', label: () => 'Mods', desc: t => t('custDescMods'), icon: () => <SlidersIcon size={15} /> },
  { id: 'channels', label: () => 'Channels', desc: t => t('custDescChannels'), icon: () => <RadioIcon size={15} /> },
  { id: 'memory', label: t => t('memory'), desc: t => t('custDescMemory'), icon: () => <BrainIcon size={15} /> },
]

/**
 * Full-canvas Customization workspace (#1807):
 * Left split rail for Plugins / MCP / Skills / Hooks / Mods / Channels / Memory;
 * Right pane renders the corresponding existing management panel directly in spacious layout.
 */
export function CustomizationView({
  t,
  lang,
  tab,
  onTab,
  control,
  sessionId,
  projectId,
  sessionTitle,
  openai,
  menuButton,
  onUseSkill,
  onOpenSession,
}: {
  t: T
  lang: Lang
  tab: CustomizationTab
  onTab: (next: CustomizationTab) => void
  control?: Control
  sessionId?: string
  projectId?: string
  sessionTitle?: (id: string) => string | undefined
  openai?: boolean
  menuButton?: ReactNode
  onUseSkill: (name: string) => void
  onOpenSession: (id: string) => void
}) {
  const [flashText, setFlashText] = useState<string>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const railListRef = useRef<HTMLDivElement>(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    const el = railListRef.current
    if (!el) return
    const reveal = () => {
      const activeEl = el.querySelector<HTMLElement>('[aria-selected="true"]')
      if (!activeEl || el.scrollWidth <= el.clientWidth + 1) return
      const lr = el.getBoundingClientRect()
      const ir = activeEl.getBoundingClientRect()
      if (!lr.width || !ir.width) return
      if (ir.right > lr.right) {
        el.scrollLeft += Math.ceil(ir.right - lr.right) + 12
      } else if (ir.left < lr.left) {
        el.scrollLeft = Math.max(0, el.scrollLeft - Math.ceil(lr.left - ir.left) - 12)
      }
    }
    reveal()
    const raf = typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame(reveal) : 0
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reveal) : undefined
    ro?.observe(el)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      ro?.disconnect()
    }
  }, [tab])

  const props: ExtProps = {
    z: text => zh(lang, text),
    lang,
    control,
    sessionId,
    sessionTitle,
    flash: text => {
      setFlashText(text)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setFlashText(undefined), 2400)
    },
  }

  const current = TAB_META.find(m => m.id === tab) ?? TAB_META[0]!

  return (
    <section className="wb-view cust-view" aria-label={t('navCustomization')}>
      <div className="cust-layout">
        <nav className="cust-rail" aria-label={t('navCustomization')}>
          <div className="cust-rail-head">
            {menuButton}
            <div>
              <h2>{t('navCustomization')}</h2>
              <p className="note">{t('custSubtitle')}</p>
            </div>
          </div>
          <div ref={railListRef} className="cust-rail-list" role="tablist" aria-orientation="vertical">
            {TAB_META.map(item => {
              const active = item.id === current.id
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  className="cust-tab"
                  data-cust-tab={item.id}
                  aria-selected={active}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onTab(item.id)}
                >
                  <span className="ico">{item.icon()}</span>
                  <span>{item.label(t)}</span>
                </button>
              )
            })}
          </div>
        </nav>
        <div className="cust-content" role="tabpanel" aria-label={current.label(t)}>
          <div className="cust-inner">
            <header className="cust-head">
              <h1>{current.label(t)}</h1>
              <p className="note">{current.desc(t)}</p>
            </header>
            <div className="cust-body">
              {current.id === 'plugins' && <PluginsBody {...props} openai={openai} />}
              {current.id === 'mcp' && <McpBody {...props} />}
              {current.id === 'skills' && <SkillsBody {...props} onUse={onUseSkill} />}
              {current.id === 'hooks' && <HooksBody {...props} />}
              {current.id === 'mods' && <ModsBody {...props} />}
              {current.id === 'channels' && <ChannelsBody {...props} />}
              {current.id === 'memory' && (
                <MemoryBody {...props} projectId={projectId} onOpenSession={onOpenSession} />
              )}
            </div>
          </div>
        </div>
      </div>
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
