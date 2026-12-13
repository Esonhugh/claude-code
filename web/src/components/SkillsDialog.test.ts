import { describe, expect, it } from 'bun:test'
import { createElement } from 'react'
import * as react from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { cleanSkillName, SkillsBody } from './SkillsDialog'
import type { Skill } from '../extApi'

;(globalThis as { React?: unknown }).React ??= react

describe('SkillsDialog', () => {
  it('strips leading slashes from skill display names', () => {
    expect(cleanSkillName('/ego-browser')).toBe('ego-browser')
    expect(cleanSkillName('ego-browser')).toBe('ego-browser')
    expect(cleanSkillName('///my-skill')).toBe('my-skill')
  })

  it('renders collapsible group headers with SVG chevrons and displays skill names without slash', () => {
    const initialSkills: Skill[] = [
      {
        name: 'ego-browser',
        display: '/ego-browser',
        description: 'Drive headless browser',
        group: 'plugin',
        where: 'plugin:ego',
        on: true,
        toggleable: true,
      },
      {
        name: 'user-helper',
        display: 'user-helper',
        description: 'Local helper',
        group: 'user',
        where: '~/.claude/skills/user-helper',
        on: true,
        toggleable: false,
      },
    ]

    const html = renderToStaticMarkup(
      createElement(SkillsBody, {
        lang: 'zh-Hans',
        z: s => s,
        flash: () => {},
        onUse: () => {},
        initialSkills,
      }),
    )

    expect(html).toContain('class="skill-group-h"')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('class="chev-svg open"')
    expect(html).toContain('<span class="memlist-name">ego-browser</span>')
    expect(html).not.toContain('>/ego-browser<')
    expect(html).toContain('<b class="mono">user-helper</b>')
  })
})
