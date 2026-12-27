import { useEffect, useRef, useState } from 'react'

export function useCompactDetailPanel() {
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 760px)')
    const update = () => setCompact(query.matches)
    query.addEventListener('change', update)
    update()
    return () => query.removeEventListener('change', update)
  }, [])
  return compact
}

export type DetailTabItem<Id extends string> = {
  id: Id
  label: string
  count?: number
  closable?: boolean
  pinned?: boolean
}

export function DetailTabs<Id extends string>({
  panelId,
  label,
  tabs,
  selected,
  onSelect,
  onCloseTab,
  onAddTab,
  closeLabel = (name: string) => `Close ${name}`,
  addLabel = 'Add tab',
  addActive = false,
}: {
  panelId: string
  label: string
  tabs: readonly DetailTabItem<Id>[]
  selected: Id
  onSelect: (id: Id) => void
  onCloseTab?: (id: Id) => void
  onAddTab?: () => void
  closeLabel?: string | ((name: string) => string)
  addLabel?: string
  addActive?: boolean
}) {
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return
      const delta = Math.abs(e.deltaX) >= Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (delta === 0) return
      e.preventDefault()
      el.scrollLeft += delta
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const tabSignature = tabs.map(t => `${t.id}:${t.count ?? 0}`).join('|')

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const reveal = () => {
      const active = el.querySelector<HTMLElement>('.tab-item.active')
      if (!active) return
      const lr = el.getBoundingClientRect()
      const ir = active.getBoundingClientRect()
      if (!lr.width || !ir.width) return
      if (ir.right > lr.right) {
        el.scrollLeft += Math.ceil(ir.right - lr.right) + 6
      } else if (ir.left < lr.left) {
        el.scrollLeft = Math.max(0, el.scrollLeft - Math.ceil(lr.left - ir.left) - 6)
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
  }, [selected, tabSignature])

  return (
    <>
      <div
        ref={listRef}
        className="tabs"
        role="tablist"
        aria-label={label}
        onKeyDown={event => {
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        const index = buttons.indexOf(event.target as HTMLButtonElement)
        if (index < 0 || !tabs.length) return
        const last = tabs.length - 1
        const next =
          event.key === 'ArrowRight'
            ? index === last
              ? 0
              : index + 1
            : event.key === 'ArrowLeft'
              ? index === 0
                ? last
                : index - 1
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? last
                  : undefined
        if (next === undefined) return
        event.preventDefault()
        buttons[next]?.focus()
        onSelect(tabs[next]!.id)
      }}
    >
      {tabs.map(({ id, label: text, count, closable, pinned }) => {
        const closeText = typeof closeLabel === 'function' ? closeLabel(text) : `${closeLabel}: ${text}`
        return (
          <div key={id} className={`tab-item${selected === id ? ' active' : ''}${pinned ? ' pinned' : ''}`}>
            <button
              role="tab"
              type="button"
              id={`${panelId}-${id}`}
              aria-controls={panelId}
              aria-selected={selected === id}
              tabIndex={selected === id ? 0 : -1}
              title={text}
              onClick={() => onSelect(id)}
            >
              {text}
              {!!count && <span className="count">{count}</span>}
            </button>
            {closable && onCloseTab && (
              <button
                type="button"
                className="tab-close"
                aria-label={closeText}
                title={closeText}
                tabIndex={-1}
                onClick={e => {
                  e.stopPropagation()
                  onCloseTab(id)
                }}
              >
                ×
              </button>
            )}
          </div>
        )
      })}
      </div>
      {onAddTab && (
        <button
          type="button"
          className={`tab-add${addActive ? ' active' : ''}`}
          aria-label={addLabel}
          title={addLabel}
          onClick={onAddTab}
        >
          +
        </button>
      )}
    </>
  )
}
