import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { PluginRefusalError } from './archiveInstall.js'
import { commandSourceConsentKey, installFromCommand } from './commandSource.js'
import {
  cachePlugin,
  copyDir,
  copyPluginToVersionedCache,
  stageLinkModeCommandPluginForZip,
} from './pluginLoader.js'
import { calculatePluginVersion } from './pluginVersioning.js'
import type { CommandPluginSource, PluginSource } from './schemas.js'
import { createZipFromDirectory, extractZipToDirectory } from './zipCache.js'

function createSymlinkedProducer(): {
  baseDir: string
  realDir: string
  linkDir: string
} {
  const baseDir = realpathSync(mkdtempSync(join(tmpdir(), 'cmd-record-')))
  const realDir = join(baseDir, 'real-producer')
  mkdirSync(join(realDir, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(realDir, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'cmdp', version: '1.0.0' }),
  )
  mkdirSync(join(realDir, 'skills', 's'), { recursive: true })
  writeFileSync(
    join(realDir, 'skills', 's', 'SKILL.md'),
    '---\nname: s\ndescription: d\n---\nbody\n',
  )
  const linkDir = join(baseDir, 'link-producer')
  symlinkSync(realDir, linkDir)
  return { baseDir, realDir: realpathSync(realDir), linkDir }
}

describe('command source install record helpers', () => {
  test('installFromCommand copy mode returns 12-hex contentVersion and resolved realpath sourceProducerPath', async () => {
    const { baseDir, realDir, linkDir } = createSymlinkedProducer()
    try {
      const target = join(baseDir, 'target-copy')
      const source: CommandPluginSource = {
        source: 'command',
        command: `echo ${linkDir}`,
      }
      const res = await installFromCommand(source, target, {
        consent: commandSourceConsentKey(source),
        pluginId: 'cmdp@lcm',
        copyDir,
      })
      expect(res.contentVersion).toMatch(/^[0-9a-f]{12}$/)
      expect(res.sourceProducerPath).toBe(realDir)
      expect(res.sourceProducerPath).not.toBe(linkDir)
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  })

  if (process.platform !== 'win32') {
    test('installFromCommand link mode returns 12-hex contentVersion and resolved realpath sourceProducerPath', async () => {
      const { baseDir, realDir, linkDir } = createSymlinkedProducer()
      try {
        const target = join(baseDir, 'target-link')
        const source: CommandPluginSource = {
          source: 'command',
          command: `echo ${linkDir}`,
          mode: 'link',
        }
        const res = await installFromCommand(source, target, {
          consent: commandSourceConsentKey(source),
          pluginId: 'cmdp@lcm',
          copyDir,
        })
        expect(res.contentVersion).toMatch(/^[0-9a-f]{12}$/)
        expect(res.sourceProducerPath).toBe(realDir)
        expect(res.sourceProducerPath).not.toBe(linkDir)
      } finally {
        rmSync(baseDir, { recursive: true, force: true })
      }
    })
  }

  test('cachePlugin forwards contentVersion and resolved sourceProducerPath for command sources', async () => {
    const { baseDir, realDir, linkDir } = createSymlinkedProducer()
    const configDir = join(baseDir, 'claude-config')
    const savedConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = configDir
    let cachedPath: string | undefined
    try {
      const source: CommandPluginSource = {
        source: 'command',
        command: `echo ${linkDir}`,
      }
      const cached = await cachePlugin(source, {
        commandSourceConsent: commandSourceConsentKey(source),
        pluginId: 'cmdp@lcm',
      })
      cachedPath = cached.path
      expect(cached.contentVersion).toMatch(/^[0-9a-f]{12}$/)
      expect(cached.sourceProducerPath).toBe(realDir)
      expect(cached.sourceProducerPath).not.toBe(linkDir)
    } finally {
      if (cachedPath) {
        rmSync(cachedPath, { recursive: true, force: true })
      }
      if (savedConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR
      } else {
        process.env.CLAUDE_CONFIG_DIR = savedConfigDir
      }
      rmSync(baseDir, { recursive: true, force: true })
    }
  })

  describe('calculatePluginVersion command & archive truth table', () => {
    const cmdSource: CommandPluginSource = {
      source: 'command',
      command: 'echo /tmp/plugin',
    }
    const digest = '5bbe83ff8baf'

    test('command + manifest.version + contentVersion appends -<12hex>', async () => {
      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp', version: '1.0.0' },
          undefined,
          undefined,
          undefined,
          digest,
        ),
      ).toBe(`1.0.0-${digest}`)
    })

    test('command + entry.version (no manifest.version) + contentVersion appends -<12hex>', async () => {
      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp' },
          undefined,
          '1.0.0',
          undefined,
          digest,
        ),
      ).toBe(`1.0.0-${digest}`)
    })

    test('command + manifest.version outranks entry.version and appends -<12hex>', async () => {
      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp', version: '2.0.0' },
          undefined,
          '1.0.0',
          undefined,
          digest,
        ),
      ).toBe(`2.0.0-${digest}`)
    })

    test('command + no base version + contentVersion returns bare 12-hex (no leading dash or unknown)', async () => {
      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp' },
          undefined,
          undefined,
          undefined,
          digest,
        ),
      ).toBe(digest)
    })

    test('command + double-suffix guard is idempotent for manifest, providedVersion, and bare digest', async () => {
      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp', version: `1.0.0-${digest}` },
          undefined,
          undefined,
          undefined,
          digest,
        ),
      ).toBe(`1.0.0-${digest}`)

      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp' },
          undefined,
          `1.0.0-${digest}`,
          undefined,
          digest,
        ),
      ).toBe(`1.0.0-${digest}`)

      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp' },
          undefined,
          digest,
          undefined,
          digest,
        ),
      ).toBe(digest)
    })

    test('command + prerelease base version still appends -<12hex>', async () => {
      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp', version: '1.0.0-beta.1' },
          undefined,
          undefined,
          undefined,
          digest,
        ),
      ).toBe(`1.0.0-beta.1-${digest}`)
    })

    test('command + pre-cache probe without contentVersion returns providedVersion as-is', async () => {
      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          undefined,
          undefined,
          `1.0.0-${digest}`,
          undefined,
          undefined,
        ),
      ).toBe(`1.0.0-${digest}`)
    })

    test('archive + manifest.version + contentVersion MUST NOT append suffix', async () => {
      const archiveSource: PluginSource = {
        source: 'archive',
        url: 'https://example.com/p.tgz',
        sha256: 'ab'.repeat(32),
      }
      expect(
        await calculatePluginVersion(
          'arch@lcm',
          archiveSource,
          { name: 'arch', version: '2.0.0' },
          undefined,
          undefined,
          undefined,
          'abababababab',
        ),
      ).toBe('2.0.0')
    })

    test('archive unpinned without manifest/entry/sha256 falls back to contentVersion', async () => {
      const unpinnedArchive: PluginSource = {
        source: 'archive',
        url: 'https://example.com/p.tgz',
      }
      expect(
        await calculatePluginVersion(
          'arch@lcm',
          unpinnedArchive,
          { name: 'arch' },
          undefined,
          undefined,
          undefined,
          'deadbeef1234',
        ),
      ).toBe('deadbeef1234')
    })

    test('empty-string manifest.version falls through to providedVersion or bare contentVersion', async () => {
      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp', version: '' },
          undefined,
          '1.2.3',
          undefined,
          digest,
        ),
      ).toBe(`1.2.3-${digest}`)

      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp', version: '' },
          undefined,
          '',
          undefined,
          digest,
        ),
      ).toBe(digest)

      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp', version: '' },
          undefined,
          undefined,
          undefined,
          digest,
        ),
      ).toBe(digest)
    })

    test('base version ending in a different 12-hex suffix still appends -<contentVersion> (no false dedup)', async () => {
      const otherDigest = '000000000000'
      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp', version: `1.0.0-${otherDigest}` },
          undefined,
          undefined,
          undefined,
          digest,
        ),
      ).toBe(`1.0.0-${otherDigest}-${digest}`)

      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp' },
          undefined,
          `1.0.0-${otherDigest}`,
          undefined,
          digest,
        ),
      ).toBe(`1.0.0-${otherDigest}-${digest}`)
    })

    test('command source with no base version and no contentVersion returns unknown', async () => {
      expect(
        await calculatePluginVersion(
          'cmdp@lcm',
          cmdSource,
          { name: 'cmdp' },
          undefined,
          undefined,
          undefined,
          undefined,
        ),
      ).toBe('unknown')
    })

    test('pinned archive (sha256) and git-subdir (gitCommitSha) outrank non-command contentVersion fallback', async () => {
      const pinnedSha = 'ABCDEF0123456789'.repeat(4)
      const pinnedArchive: PluginSource = {
        source: 'archive',
        url: 'https://example.com/p.tgz',
        sha256: pinnedSha,
      }
      expect(
        await calculatePluginVersion(
          'arch@lcm',
          pinnedArchive,
          { name: 'arch' },
          undefined,
          undefined,
          undefined,
          '999999999999',
        ),
      ).toBe('abcdef012345')

      const gitSubdirSource: PluginSource = {
        source: 'git-subdir',
        url: 'https://example.com/mono.git',
        path: './plugins/demo/',
      }
      const fullCommitSha = '1234567890abcdef1234567890abcdef12345678'
      const expectedPathHash = createHash('sha256')
        .update('plugins/demo')
        .digest('hex')
        .substring(0, 8)
      expect(
        await calculatePluginVersion(
          'sub@lcm',
          gitSubdirSource,
          { name: 'sub' },
          undefined,
          undefined,
          fullCommitSha,
          '999999999999',
        ),
      ).toBe(`1234567890ab-${expectedPathHash}`)
    })
  })

  if (process.platform !== 'win32') {
    describe('stageLinkModeCommandPluginForZip & dir-mode copyPluginToVersionedCache white-box coverage', () => {
      test('stages top-level regular files, valid internal symlinks, multi-hop chains, self-root, symlink loops, and direct non-symlink entries while excluding .git', async () => {
        const baseDir = realpathSync(
          mkdtempSync(join(tmpdir(), 'cmd-stage-zip-')),
        )
        try {
          const producer = join(baseDir, 'prod')
          mkdirSync(join(producer, 'docs'), { recursive: true })
          mkdirSync(join(producer, '.git'), { recursive: true })
          writeFileSync(join(producer, 'SKILL.md'), '# top-level skill\n')
          writeFileSync(
            join(producer, '.mcp.json'),
            JSON.stringify({ mcpServers: {} }),
          )
          writeFileSync(join(producer, 'docs', 'guide.md'), 'guide body\n')
          writeFileSync(join(producer, '.git', 'HEAD'), 'ref: refs/heads/main\n')
          // Top-level valid internal symlink & multi-hop chain
          symlinkSync('docs/guide.md', join(producer, 'GUIDE.md'))
          symlinkSync('docs/guide.md', join(producer, 'chain-mid.md'))
          symlinkSync('chain-mid.md', join(producer, 'chain-top.md'))
          // Top-level & nested self-directory symlinks plus symlink loop
          symlinkSync('.', join(producer, 'self'))
          symlinkSync('.', join(producer, 'docs', 'self'))
          symlinkSync('loop-b', join(producer, 'loop-a'))
          symlinkSync('loop-a', join(producer, 'loop-b'))

          const sourcePath = join(baseDir, 'source-links')
          mkdirSync(sourcePath, { recursive: true })
          for (const entryName of [
            'SKILL.md',
            '.mcp.json',
            'docs',
            'GUIDE.md',
            'chain-mid.md',
            'chain-top.md',
            'self',
            'loop-a',
            'loop-b',
            '.git',
          ]) {
            symlinkSync(join(producer, entryName), join(sourcePath, entryName))
          }
          // Direct non-symlink directory and file entries in sourcePath
          mkdirSync(join(sourcePath, 'direct-dir'), { recursive: true })
          writeFileSync(
            join(sourcePath, 'direct-dir', 'note.txt'),
            'direct dir content',
          )
          writeFileSync(join(sourcePath, 'DIRECT.md'), 'direct file content')

          const stagingPath = join(baseDir, 'staging')
          await stageLinkModeCommandPluginForZip(
            sourcePath,
            stagingPath,
            producer,
          )

          // Top-level regular files materialized as real files
          expect(lstatSync(join(stagingPath, 'SKILL.md')).isFile()).toBe(true)
          expect(
            lstatSync(join(stagingPath, 'SKILL.md')).isSymbolicLink(),
          ).toBe(false)
          expect(readFileSync(join(stagingPath, 'SKILL.md'), 'utf8')).toBe(
            '# top-level skill\n',
          )
          expect(lstatSync(join(stagingPath, '.mcp.json')).isFile()).toBe(true)
          expect(readFileSync(join(stagingPath, '.mcp.json'), 'utf8')).toBe(
            '{"mcpServers":{}}',
          )

          // Top-level internal symlink & multi-hop chain preserved as relative symlinks inside staging
          expect(
            lstatSync(join(stagingPath, 'GUIDE.md')).isSymbolicLink(),
          ).toBe(true)
          expect(readlinkSync(join(stagingPath, 'GUIDE.md'))).toBe(
            join('docs', 'guide.md'),
          )
          expect(readFileSync(join(stagingPath, 'GUIDE.md'), 'utf8')).toBe(
            'guide body\n',
          )
          expect(
            lstatSync(join(stagingPath, 'chain-top.md')).isSymbolicLink(),
          ).toBe(true)
          expect(readlinkSync(join(stagingPath, 'chain-top.md'))).toBe(
            join('docs', 'guide.md'),
          )
          expect(readFileSync(join(stagingPath, 'chain-top.md'), 'utf8')).toBe(
            'guide body\n',
          )

          // Self-root symlink, nested self-directory symlink, and symlink loop handled without hang/crash
          expect(lstatSync(join(stagingPath, 'self')).isSymbolicLink()).toBe(
            true,
          )
          expect(readlinkSync(join(stagingPath, 'self'))).toBe('.')
          expect(
            lstatSync(join(stagingPath, 'docs', 'self')).isSymbolicLink(),
          ).toBe(true)
          expect(readlinkSync(join(stagingPath, 'docs', 'self'))).toBe('.')
          expect(lstatSync(join(stagingPath, 'loop-a')).isSymbolicLink()).toBe(
            true,
          )
          expect(lstatSync(join(stagingPath, 'loop-b')).isSymbolicLink()).toBe(
            true,
          )

          // Direct non-symlink entries copied cleanly; .git excluded
          expect(readFileSync(join(stagingPath, 'DIRECT.md'), 'utf8')).toBe(
            'direct file content',
          )
          expect(
            readFileSync(join(stagingPath, 'direct-dir', 'note.txt'), 'utf8'),
          ).toBe('direct dir content')
          expect(existsSync(join(stagingPath, '.git'))).toBe(false)
        } finally {
          rmSync(baseDir, { recursive: true, force: true })
        }
      })

      test('enforces resolvedProducerRoot containment (outside, sibling prefix-collision, root self), handles broken symlinks, FIFO skip, and producerRoot=undefined fallback', async () => {
        const baseDir = realpathSync(
          mkdtempSync(join(tmpdir(), 'cmd-stage-guard-')),
        )
        try {
          const producer = join(baseDir, 'prod')
          const siblingEvil = join(baseDir, 'prod-evil')
          const outsideSecret = join(baseDir, 'outside-secret.txt')
          mkdirSync(join(producer, 'docs'), { recursive: true })
          mkdirSync(siblingEvil, { recursive: true })
          writeFileSync(outsideSecret, 'SECRET_OUTSIDE')
          writeFileSync(join(siblingEvil, 'secret.txt'), 'SECRET_PREFIX')
          writeFileSync(join(producer, 'ok.md'), 'ok content')
          writeFileSync(join(producer, 'docs', 'guide.md'), 'internal guide')
          symlinkSync('docs/guide.md', join(producer, 'GUIDE.md'))
          symlinkSync(outsideSecret, join(producer, 'inside-escape.md'))

          // Named pipe (FIFO) in producer — must be skipped without blocking or throwing
          const fifoPath = join(producer, 'pipe.fifo')
          let fifoCreated = false
          try {
            execFileSync('mkfifo', [fifoPath], { stdio: 'pipe' })
            fifoCreated = true
          } catch {
            fifoCreated = false
          }

          const sourcePath = join(baseDir, 'source-guard')
          mkdirSync(sourcePath, { recursive: true })
          symlinkSync(join(producer, 'ok.md'), join(sourcePath, 'ok.md'))
          symlinkSync(outsideSecret, join(sourcePath, 'escape-outside.txt'))
          symlinkSync(
            join(siblingEvil, 'secret.txt'),
            join(sourcePath, 'escape-prefix.txt'),
          )
          symlinkSync(producer, join(sourcePath, 'escape-root'))
          symlinkSync(
            join(producer, 'inside-escape.md'),
            join(sourcePath, 'inside-escape.md'),
          )
          symlinkSync(
            join(producer, 'does-not-exist'),
            join(sourcePath, 'broken-link'),
          )
          if (fifoCreated) {
            symlinkSync(fifoPath, join(sourcePath, 'pipe.fifo'))
          }

          const stagingGuarded = join(baseDir, 'staging-guarded')
          await stageLinkModeCommandPluginForZip(
            sourcePath,
            stagingGuarded,
            producer,
          )

          expect(readdirSync(stagingGuarded).sort()).toEqual(['ok.md'])
          expect(readFileSync(join(stagingGuarded, 'ok.md'), 'utf8')).toBe(
            'ok content',
          )

          // Fallback when producerRoot is undefined
          const sourceNoRoot = join(baseDir, 'source-no-root')
          mkdirSync(sourceNoRoot, { recursive: true })
          symlinkSync(join(producer, 'ok.md'), join(sourceNoRoot, 'ok.md'))
          symlinkSync(join(producer, 'docs'), join(sourceNoRoot, 'docs'))
          symlinkSync(
            join(producer, 'GUIDE.md'),
            join(sourceNoRoot, 'GUIDE.md'),
          )
          symlinkSync(
            join(producer, 'inside-escape.md'),
            join(sourceNoRoot, 'inside-escape.md'),
          )

          const stagingNoRoot = join(baseDir, 'staging-no-root')
          await stageLinkModeCommandPluginForZip(
            sourceNoRoot,
            stagingNoRoot,
            undefined,
          )
          expect(readdirSync(stagingNoRoot).sort()).toEqual([
            'GUIDE.md',
            'docs',
            'ok.md',
          ])
          expect(
            lstatSync(join(stagingNoRoot, 'GUIDE.md')).isSymbolicLink(),
          ).toBe(true)
          expect(readFileSync(join(stagingNoRoot, 'GUIDE.md'), 'utf8')).toBe(
            'internal guide',
          )
          expect(existsSync(join(stagingNoRoot, 'inside-escape.md'))).toBe(
            false,
          )
        } finally {
          rmSync(baseDir, { recursive: true, force: true })
        }
      })

      test('dir-mode copyPluginToVersionedCache resolves relative symlinks and copies direct non-symlink files and directories for mode: link', async () => {
        const baseDir = realpathSync(
          mkdtempSync(join(tmpdir(), 'cmd-dir-copy-')),
        )
        const savedConfigDir = process.env.CLAUDE_CONFIG_DIR
        const savedZipMode = process.env.CLAUDE_CODE_PLUGIN_USE_ZIP_CACHE
        process.env.CLAUDE_CONFIG_DIR = join(baseDir, 'config')
        delete process.env.CLAUDE_CODE_PLUGIN_USE_ZIP_CACHE
        try {
          const producer = join(baseDir, 'prod')
          mkdirSync(join(producer, '.claude-plugin'), { recursive: true })
          mkdirSync(join(producer, 'skills', 's'), { recursive: true })
          writeFileSync(
            join(producer, '.claude-plugin', 'plugin.json'),
            JSON.stringify({ name: 'linkdirect', version: '1.0.0' }),
          )
          writeFileSync(join(producer, 'skills', 's', 'SKILL.md'), 'skill body')

          const sourcePath = join(baseDir, 'source-dir-link')
          mkdirSync(sourcePath, { recursive: true })
          // Relative symlink (exercises !isAbsolute(rawTarget) resolution)
          symlinkSync(
            relative(sourcePath, join(producer, 'skills')),
            join(sourcePath, 'skills'),
          )
          // Absolute symlink
          symlinkSync(
            join(producer, '.claude-plugin'),
            join(sourcePath, '.claude-plugin'),
          )
          // Direct non-symlink directory and file entries
          mkdirSync(join(sourcePath, 'direct-dir'), { recursive: true })
          writeFileSync(join(sourcePath, 'direct-dir', 'a.txt'), 'direct-a')
          writeFileSync(join(sourcePath, 'DIRECT.md'), 'direct-md')
          // .git must be skipped
          mkdirSync(join(sourcePath, '.git'), { recursive: true })
          writeFileSync(join(sourcePath, '.git', 'HEAD'), 'ref: refs/heads/main')

          const cached = await copyPluginToVersionedCache(
            sourcePath,
            'linkdirect@mkt',
            '1.0.0-abcdef123456',
            {
              name: 'linkdirect',
              strict: true,
              source: {
                source: 'command',
                command: `echo ${producer}`,
                mode: 'link',
              },
            },
            undefined,
            { sourceProducerPath: producer },
          )

          expect(lstatSync(join(cached, 'skills')).isSymbolicLink()).toBe(true)
          expect(readlinkSync(join(cached, 'skills'))).toBe(
            join(producer, 'skills'),
          )
          expect(
            lstatSync(join(cached, '.claude-plugin')).isSymbolicLink(),
          ).toBe(true)
          expect(readlinkSync(join(cached, '.claude-plugin'))).toBe(
            join(producer, '.claude-plugin'),
          )
          expect(readFileSync(join(cached, 'direct-dir', 'a.txt'), 'utf8')).toBe(
            'direct-a',
          )
          expect(readFileSync(join(cached, 'DIRECT.md'), 'utf8')).toBe(
            'direct-md',
          )
          expect(existsSync(join(cached, '.git'))).toBe(false)
        } finally {
          if (savedConfigDir === undefined) {
            delete process.env.CLAUDE_CONFIG_DIR
          } else {
            process.env.CLAUDE_CONFIG_DIR = savedConfigDir
          }
          if (savedZipMode === undefined) {
            delete process.env.CLAUDE_CODE_PLUGIN_USE_ZIP_CACHE
          } else {
            process.env.CLAUDE_CODE_PLUGIN_USE_ZIP_CACHE = savedZipMode
          }
          rmSync(baseDir, { recursive: true, force: true })
        }
      })

      test('copyDir and copy-mode installFromCommand preserve top-level and nested self-directory symlinks (.) and zip cleanly', async () => {
        const baseDir = realpathSync(
          mkdtempSync(join(tmpdir(), 'cmd-copydir-self-')),
        )
        try {
          const producer = join(baseDir, 'prod')
          mkdirSync(join(producer, '.claude-plugin'), { recursive: true })
          mkdirSync(join(producer, 'docs'), { recursive: true })
          writeFileSync(
            join(producer, '.claude-plugin', 'plugin.json'),
            JSON.stringify({ name: 'selfp', version: '1.0.0' }),
          )
          writeFileSync(join(producer, 'docs', 'guide.md'), 'guide body\n')
          // Both top-level and nested self-directory symlinks resolve to dirname(destPath)
          symlinkSync('.', join(producer, 'self'))
          symlinkSync('.', join(producer, 'docs', 'current'))

          // Direct copyDir regression check
          const destCopy = join(baseDir, 'dest-copy')
          await copyDir(producer, destCopy)
          expect(lstatSync(join(destCopy, 'self')).isSymbolicLink()).toBe(true)
          expect(readlinkSync(join(destCopy, 'self'))).toBe('.')
          expect(
            lstatSync(join(destCopy, 'docs', 'current')).isSymbolicLink(),
          ).toBe(true)
          expect(readlinkSync(join(destCopy, 'docs', 'current'))).toBe('.')
          expect(
            readFileSync(join(destCopy, 'docs', 'guide.md'), 'utf8'),
          ).toBe('guide body\n')

          // Copy-mode installFromCommand regression check
          const targetCopy = join(baseDir, 'target-copy')
          const source: CommandPluginSource = {
            source: 'command',
            command: `echo ${producer}`,
            mode: 'copy',
          }
          const res = await installFromCommand(source, targetCopy, {
            consent: commandSourceConsentKey(source),
            pluginId: 'selfp@lcm',
            copyDir,
          })
          expect(res.contentVersion).toMatch(/^[0-9a-f]{12}$/)
          expect(res.sourceProducerPath).toBe(producer)
          expect(lstatSync(join(targetCopy, 'self')).isSymbolicLink()).toBe(
            true,
          )
          expect(readlinkSync(join(targetCopy, 'self'))).toBe('.')
          expect(
            lstatSync(join(targetCopy, 'docs', 'current')).isSymbolicLink(),
          ).toBe(true)
          expect(readlinkSync(join(targetCopy, 'docs', 'current'))).toBe('.')

          // Confirm createZipFromDirectory skips self-directory symlinks cleanly without hanging or crashing
          const destZip = await createZipFromDirectory(destCopy)
          const targetZip = await createZipFromDirectory(targetCopy)
          expect(destZip.length).toBeGreaterThan(0)
          expect(targetZip.length).toBeGreaterThan(0)

          const extractedDir = join(baseDir, 'extracted')
          const extractedFiles = await extractZipToDirectory(
            join(baseDir, 'unused.zip'),
            extractedDir,
            Buffer.from(targetZip),
          )
          expect(extractedFiles.sort()).toEqual([
            '.claude-plugin/plugin.json',
            'docs/guide.md',
          ])
          expect(
            readFileSync(join(extractedDir, 'docs', 'guide.md'), 'utf8'),
          ).toBe('guide body\n')
        } finally {
          rmSync(baseDir, { recursive: true, force: true })
        }
      })

      test('link-mode installFromCommand refuses top-level self/outside/broken symlinks and allows internal and nested symlinks matching official 2.1.337', async () => {
        const baseDir = realpathSync(
          mkdtempSync(join(tmpdir(), 'cmd-link-contain-')),
        )
        try {
          const outside = join(baseDir, 'outside.txt')
          writeFileSync(outside, 'outside-secret\n')

          const makeProducer = (name: string) => {
            const dir = join(baseDir, name)
            mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
            mkdirSync(join(dir, 'skills', 's'), { recursive: true })
            writeFileSync(
              join(dir, '.claude-plugin', 'plugin.json'),
              JSON.stringify({ name: 'linkp', version: '1.0.0' }),
            )
            writeFileSync(
              join(dir, 'skills', 's', 'SKILL.md'),
              '---\nname: s\ndescription: d\n---\nbody\n',
            )
            return dir
          }

          const linkSource = (dir: string): CommandPluginSource => ({
            source: 'command',
            command: `echo ${dir}`,
            mode: 'link',
          })

          // 1. Top-level self symlink (.) -> PluginRefusalError
          const selfProd = makeProducer('prod-self')
          symlinkSync('.', join(selfProd, 'self-link'))
          const selfTarget = join(baseDir, 'target-self')
          await expect(
            installFromCommand(linkSource(selfProd), selfTarget, {
              consent: commandSourceConsentKey(linkSource(selfProd)),
              pluginId: 'linkp@lcm',
              copyDir,
            }),
          ).rejects.toThrow(PluginRefusalError)
          await expect(
            installFromCommand(linkSource(selfProd), selfTarget, {
              consent: commandSourceConsentKey(linkSource(selfProd)),
              pluginId: 'linkp@lcm',
              copyDir,
            }),
          ).rejects.toThrow(
            'A top-level entry of the plugin directory its command produced (self-link) points outside that directory; refusing to link it.',
          )
          expect(existsSync(selfTarget)).toBe(false)

          // 2. Top-level outside symlink -> PluginRefusalError
          const outProd = makeProducer('prod-out')
          symlinkSync(outside, join(outProd, 'out-link'))
          const outTarget = join(baseDir, 'target-out')
          await expect(
            installFromCommand(linkSource(outProd), outTarget, {
              consent: commandSourceConsentKey(linkSource(outProd)),
              pluginId: 'linkp@lcm',
              copyDir,
            }),
          ).rejects.toThrow(
            'A top-level entry of the plugin directory its command produced (out-link) points outside that directory; refusing to link it.',
          )
          expect(existsSync(outTarget)).toBe(false)

          // 3. Top-level broken symlink -> plain Error (not PluginRefusalError)
          const brokenProd = makeProducer('prod-broken')
          symlinkSync('missing.txt', join(brokenProd, 'broken-in'))
          const brokenTarget = join(baseDir, 'target-broken')
          let caught: unknown
          try {
            await installFromCommand(linkSource(brokenProd), brokenTarget, {
              consent: commandSourceConsentKey(linkSource(brokenProd)),
              pluginId: 'linkp@lcm',
              copyDir,
            })
          } catch (err) {
            caught = err
          }
          expect(caught).toBeInstanceOf(Error)
          expect(caught).not.toBeInstanceOf(PluginRefusalError)
          expect((caught as Error).message).toBe(
            'A top-level entry of the plugin directory its command produced could not be resolved (broken-in); refusing to link it.',
          )
          expect(existsSync(brokenTarget)).toBe(false)

          // 4. Top-level internal symlink + nested external symlink -> allowed
          const okProd = makeProducer('prod-ok')
          symlinkSync('skills/s', join(okProd, 'in-link'))
          mkdirSync(join(okProd, 'skills', 'sub'), { recursive: true })
          symlinkSync(outside, join(okProd, 'skills', 'sub', 'ext.txt'))
          const okTarget = join(baseDir, 'target-ok')
          const okRes = await installFromCommand(linkSource(okProd), okTarget, {
            consent: commandSourceConsentKey(linkSource(okProd)),
            pluginId: 'linkp@lcm',
            copyDir,
          })
          expect(okRes.sourceProducerPath).toBe(okProd)
          expect(lstatSync(join(okTarget, 'in-link')).isSymbolicLink()).toBe(true)
        } finally {
          rmSync(baseDir, { recursive: true, force: true })
        }
      })
    })
  }
})
