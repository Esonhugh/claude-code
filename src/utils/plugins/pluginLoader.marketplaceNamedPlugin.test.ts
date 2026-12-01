import { expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// remotion@remotion: the plugin shares its marketplace's name, so the legacy
// cache/<plugin>/ path is the marketplace's cache/<marketplace>/ directory.
test('downloading a plugin named after its marketplace keeps the installed version', async () => {
  ;(globalThis as any).MACRO = { VERSION: 'test' }
  const dir = mkdtempSync(join(tmpdir(), 'marketplace-named-plugin-'))
  const saved = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = dir
  try {
    const loader = await import('./pluginLoader.js')
    const source = join(dir, 'source')
    mkdirSync(join(source, '.claude-plugin'), { recursive: true })
    mkdirSync(join(source, 'skills/a'), { recursive: true })
    writeFileSync(join(source, 'skills/a/SKILL.md'), 'skill')
    writeFileSync(
      join(source, '.claude-plugin/plugin.json'),
      JSON.stringify({ name: 'remotion', version: '4.0.548' }),
    )
    const installed = loader.getVersionedCachePath('remotion@remotion', '4.0.548')
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, 'installed'), '')

    const cached = await loader.cachePlugin(source as never, {
      manifest: { name: 'remotion' },
      pluginId: 'remotion@remotion',
    })
    expect(existsSync(join(installed, 'installed'))).toBe(true)
    expect(cached.path).not.toBe(join(dir, 'plugins/cache/remotion'))

    const next = await loader.copyPluginToVersionedCache(
      cached.path,
      'remotion@remotion',
      '4.0.549',
    )
    expect(readdirSync(join(next, 'skills'))).toEqual(['a'])
    rmSync(cached.path, { recursive: true, force: true })
    expect(readdirSync(join(dir, 'plugins/cache/remotion'))).toEqual(['remotion'])
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = saved
    rmSync(dir, { recursive: true, force: true })
  }
})
