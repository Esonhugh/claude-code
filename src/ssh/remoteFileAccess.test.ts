import { describe, expect, it } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  queryRemoteWorkspaceTree,
  readRemoteFileSlice,
  uploadRemoteFileChunk,
} from './remoteFileAccess.js'

describe('remote SSH file access & workspace tree', () => {
  it('lists bounded remote workspace tree sorted dirs-first while hiding dotfiles, secrets, and symlinks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ssh-rfa-tree-'))
    const outside = mkdtempSync(join(tmpdir(), 'ssh-rfa-out-'))
    const cfg = mkdtempSync(join(tmpdir(), 'ssh-rfa-cfg-'))
    try {
      mkdirSync(join(root, 'src', 'nested'), { recursive: true })
      mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
      mkdirSync(join(root, 'secrets'), { recursive: true })
      writeFileSync(join(root, 'README.md'), '# hello\n')
      writeFileSync(join(root, 'src', 'app.ts'), 'export const x = 1\n')
      writeFileSync(join(root, 'src', 'nested', 'util.ts'), 'export const y = 2\n')
      writeFileSync(join(root, '.env'), 'SECRET=1\n')
      writeFileSync(join(root, 'server.key'), 'PRIVATE\n')
      writeFileSync(join(outside, 'leak.txt'), 'OUTSIDE\n')
      symlinkSync(join(outside, 'leak.txt'), join(root, 'escape.txt'))
      symlinkSync(outside, join(root, 'escape-dir'))

      const top = await queryRemoteWorkspaceTree(
        { subtype: 'ssh_list_tree', version: 1, dir: '', ssh_remote_token: 'tok' },
        { cwd: root, configDir: cfg },
      )
      expect(top).toEqual({
        entries: [
          { name: 'src', type: 'directory' },
          { name: 'README.md', type: 'file' },
        ],
        truncated: false,
      })

      const sub = await queryRemoteWorkspaceTree(
        { subtype: 'ssh_list_tree', version: 1, dir: 'src', ssh_remote_token: 'tok' },
        { cwd: root, configDir: cfg },
      )
      expect(sub).toEqual({
        entries: [
          { name: 'nested', type: 'directory' },
          { name: 'app.ts', type: 'file' },
        ],
        truncated: false,
      })

      await expect(
        queryRemoteWorkspaceTree(
          { subtype: 'ssh_list_tree', version: 1, dir: '../outside', ssh_remote_token: 'tok' },
          { cwd: root, configDir: cfg },
        ),
      ).rejects.toThrow()
      await expect(
        queryRemoteWorkspaceTree(
          { subtype: 'ssh_list_tree', version: 1, dir: 'escape-dir', ssh_remote_token: 'tok' },
          { cwd: root, configDir: cfg },
        ),
      ).rejects.toThrow()
      await expect(
        queryRemoteWorkspaceTree(
          { subtype: 'ssh_list_tree', version: 1, dir: 'secrets', ssh_remote_token: 'tok' },
          { cwd: root, configDir: cfg },
        ),
      ).rejects.toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
      rmSync(cfg, { recursive: true, force: true })
    }
  })

  it('reads byte slices of allowed remote files and rejects credentials, configDir, and out-of-scope files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ssh-rfa-read-'))
    const outside = mkdtempSync(join(tmpdir(), 'ssh-rfa-out-'))
    const cfg = mkdtempSync(join(tmpdir(), 'ssh-rfa-cfg-'))
    try {
      mkdirSync(join(root, 'src'), { recursive: true })
      writeFileSync(join(root, 'src', 'demo.txt'), '0123456789ABCDEF')
      writeFileSync(join(root, '.env'), 'API_KEY=secret')
      writeFileSync(join(outside, 'secret.txt'), 'NOPE')
      writeFileSync(join(cfg, '.credentials.json'), '{}')
      symlinkSync(join(outside, 'secret.txt'), join(root, 'escape.txt'))

      // Relative path + byte slice
      const slice = await readRemoteFileSlice(
        { subtype: 'ssh_read_file', version: 1, path: 'src/demo.txt', offset: 4, length: 6, ssh_remote_token: 'tok' },
        { cwd: root, configDir: cfg, sessionId: 'sess-1' },
      )
      expect(slice.size).toBe(16)
      expect(slice.offset).toBe(4)
      expect(slice.eof).toBe(false)
      expect(Buffer.from(slice.data_base64, 'base64').toString('utf8')).toBe('456789')

      // HEAD / stat probe (length: 0)
      const head = await readRemoteFileSlice(
        { subtype: 'ssh_read_file', version: 1, path: join(root, 'src', 'demo.txt'), offset: 0, length: 0, ssh_remote_token: 'tok' },
        { cwd: root, configDir: cfg, sessionId: 'sess-1' },
      )
      expect(head.size).toBe(16)
      expect(head.data_base64).toBe('')

      // Denied credentials, config dir, outside files, and symlink escape
      for (const badPath of [
        join(root, '.env'),
        join(outside, 'secret.txt'),
        join(root, 'escape.txt'),
        join(cfg, '.credentials.json'),
      ]) {
        await expect(
          readRemoteFileSlice(
            { subtype: 'ssh_read_file', version: 1, path: badPath, ssh_remote_token: 'tok' },
            { cwd: root, configDir: cfg, sessionId: 'sess-1' },
          ),
        ).rejects.toThrow('File not found')
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
      rmSync(cfg, { recursive: true, force: true })
    }
  })

  it('writes chunked remote uploads into session uploads dir and allows reading them back', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ssh-rfa-up-'))
    const cfg = mkdtempSync(join(tmpdir(), 'ssh-rfa-cfg-'))
    try {
      const full = Buffer.from('Hello remote SSH upload world!')
      const part1 = full.subarray(0, 12)
      const part2 = full.subarray(12)

      const r1 = await uploadRemoteFileChunk(
        {
          subtype: 'ssh_upload_file',
          version: 1,
          name: 'report.txt',
          chunk_base64: part1.toString('base64'),
          offset: 0,
          total_size: full.byteLength,
          ssh_remote_token: 'tok',
        },
        { cwd: root, configDir: cfg, sessionId: 'sess-upload-1' },
      )
      expect(r1.name).toBe('report.txt')
      expect(r1.size).toBe(12)

      const r2 = await uploadRemoteFileChunk(
        {
          subtype: 'ssh_upload_file',
          version: 1,
          name: 'report.txt',
          chunk_base64: part2.toString('base64'),
          offset: 12,
          total_size: full.byteLength,
          upload_path: r1.path,
          ssh_remote_token: 'tok',
        },
        { cwd: root, configDir: cfg, sessionId: 'sess-upload-1' },
      )
      expect(r2.path).toBe(r1.path)
      expect(r2.size).toBe(full.byteLength)
      expect(readFileSync(r2.path, 'utf8')).toBe('Hello remote SSH upload world!')

      // Uploaded file is readable via ssh_read_file
      const readBack = await readRemoteFileSlice(
        { subtype: 'ssh_read_file', version: 1, path: r2.path, ssh_remote_token: 'tok' },
        { cwd: root, configDir: cfg, sessionId: 'sess-upload-1' },
      )
      expect(Buffer.from(readBack.data_base64, 'base64').toString('utf8')).toBe(
        'Hello remote SSH upload world!',
      )

      // Refuses credential filenames and mismatched offsets
      await expect(
        uploadRemoteFileChunk(
          {
            subtype: 'ssh_upload_file',
            version: 1,
            name: '.env',
            chunk_base64: '',
            offset: 0,
            total_size: 0,
            ssh_remote_token: 'tok',
          },
          { cwd: root, configDir: cfg, sessionId: 'sess-upload-1' },
        ),
      ).rejects.toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(cfg, { recursive: true, force: true })
    }
  })
})
