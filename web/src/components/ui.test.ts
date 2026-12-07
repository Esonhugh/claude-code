import { describe, expect, it } from 'bun:test'
import { translate } from '../i18n'
import { canPickDirectory, compactHint, followScroll, isDesktop, menuFooterSpace, MODES, modeOf, pickDirectory, scrollToEnd, type T } from './ui'

describe('followScroll', () => {
  const at = (scrollTop: number) => ({ scrollHeight: 2000, clientHeight: 500, scrollTop })

  it('stops following when the reader scrolls up, even while output keeps coming', () => {
    const top = { current: 1500 }
    expect(followScroll(at(1200), true, top)).toBe(false)
    // More output grew the feed; the reader stays where they scrolled to.
    expect(followScroll(at(1200), false, top)).toBe(false)
    expect(followScroll(at(1300), false, top)).toBe(false)
  })

  it('follows again at the bottom, and keeps following when a late event lands mid-feed', () => {
    const top = { current: 0 }
    expect(followScroll(at(1480), false, top)).toBe(true)
    expect(followScroll(at(1490), true, top)).toBe(true)
  })

  it('ignores subpixel rounding jitter while staying stuck on a growing feed', () => {
    const top = { current: 1400 }
    expect(followScroll({ scrollHeight: 2200, clientHeight: 500, scrollTop: 1399.5 }, true, top)).toBe(true)
    expect(followScroll({ scrollHeight: 2200, clientHeight: 500, scrollTop: 1350 }, true, top)).toBe(false)
  })
})

describe('scrollToEnd', () => {
  it('syncs lastTop when snapping a shorter feed to the bottom so followScroll stays stuck', () => {
    const top = { current: 4000 }
    const el = { scrollHeight: 900, clientHeight: 500, scrollTop: 0 }
    // Browser clamps scrollTop to scrollHeight - clientHeight; mimic with a setter.
    let currentTop = 0
    const clamped = {
      get scrollHeight() { return el.scrollHeight },
      get clientHeight() { return el.clientHeight },
      get scrollTop() { return currentTop },
      set scrollTop(v: number) { currentTop = Math.min(v, el.scrollHeight - el.clientHeight) },
    }
    scrollToEnd(clamped, top)
    expect(clamped.scrollTop).toBe(400)
    expect(top.current).toBe(400)
    // New assistant reply arrives and grows scrollHeight before the next scroll event fires.
    el.scrollHeight = 1200
    expect(followScroll(clamped, true, top)).toBe(true)
  })
})

describe('compactHint', () => {
  const t = ((key: string, vars?: Record<string, string>) => `${key}${vars ? ` ${vars.n}` : ''}`) as T
  const fmt = (n: number) => String(n)

  it('counts down to the threshold instead of showing the fixed buffer', () => {
    expect(compactHint(t, 56_000, 167_000, fmt)).toBe('compactIn 111000')
    expect(compactHint(t, 150_000, 167_000, fmt)).toBe('compactIn 17000')
  })

  it('says the point is passed when the conversation is over the threshold', () => {
    expect(compactHint(t, 241_000, 167_000, fmt)).toBe('compactDue')
  })
})

describe('modeOf', () => {
  it('names the default mode as the TUI footer does', () => {
    expect(modeOf('default').label).toBe('manual mode on')
    expect(modeOf(undefined).label).toBe('manual mode on')
  })

  it('provides localized full and short labels across all locales without English leakage in Chinese', () => {
    for (const m of MODES) {
      expect(translate('en', m.labelKey)).toBe(m.label)
      expect(translate('en', m.shortKey).length).toBeGreaterThan(0)
      expect(translate('zh-Hans', m.labelKey)).not.toMatch(/mode on|permissions on|edits on/)
      expect(translate('zh-Hant', m.labelKey)).not.toMatch(/mode on|permissions on|edits on/)
      expect(translate('zh-Hans', m.shortKey).length).toBeGreaterThan(0)
      expect(translate('zh-Hant', m.shortKey).length).toBeGreaterThan(0)
    }
  })
})

describe('desktop bridge helpers', () => {
  const withWindow = async (value: unknown, fn: () => Promise<void> | void) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
    try {
      if (value === undefined) Reflect.deleteProperty(globalThis, 'window')
      else Object.defineProperty(globalThis, 'window', { configurable: true, value })
      await fn()
    } finally {
      if (original) Object.defineProperty(globalThis, 'window', original)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  }

  it('detects desktop presence and delegates pickDirectory safely', async () => {
    await withWindow(undefined, async () => {
      expect(isDesktop()).toBe(false)
      expect(canPickDirectory()).toBe(false)
      expect(await pickDirectory('/tmp')).toBeNull()
    })
    const calls: (string | undefined)[] = []
    await withWindow({
      claudeDesktop: {
        pickDirectory: async (defaultPath?: string) => {
          calls.push(defaultPath)
          return '/picked/dir'
        },
      },
    }, async () => {
      expect(isDesktop()).toBe(true)
      expect(canPickDirectory()).toBe(true)
      expect(await pickDirectory('/start')).toBe('/picked/dir')
      expect(calls).toEqual(['/start'])
    })
    await withWindow({
      claudeDesktop: { pickDirectory: async () => Promise.reject(new Error('denied')) },
    }, async () => {
      expect(await pickDirectory()).toBeNull()
    })
  })
})

describe('menuFooterSpace', () => {
  it('leaves menus without a footer unchanged', () => {
    expect(menuFooterSpace(260, 0)).toEqual({ short: false, scrollPaddingBottom: '' })
  })

  it('unsticks the effort footer on short menus so model rows stay reachable', () => {
    expect(menuFooterSpace(200, 95)).toEqual({ short: true, scrollPaddingBottom: '' })
    expect(menuFooterSpace(280, 165)).toEqual({ short: true, scrollPaddingBottom: '' })
  })

  it('reserves scroll-padding-bottom for the sticky footer on taller menus', () => {
    expect(menuFooterSpace(438, 95)).toEqual({ short: false, scrollPaddingBottom: '101px' })
  })
})
