import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  ScheduleError,
  updateSchedule,
} from './schedules.js'

const dirs: string[] = []
function tempDir(prefix = 'claude-schedules-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('web schedules backend (#1807)', () => {
  it('lists, creates, updates, and deletes schedules across workspace and project folders', async () => {
    const ws = tempDir('ws-')
    const proj = tempDir('proj-')
    const now = new Date(2026, 11, 25, 8, 0, 0).getTime()

    const created1 = await createSchedule(
      { cwd: ws, label: 'workspace' },
      { cron: '0 9 * * 1-5', prompt: 'Check CI status', recurring: true },
      now,
    )
    expect(created1.id.length).toBe(8)
    expect(created1.recurring).toBe(true)
    expect(created1.human).toContain('9:00')
    expect(created1.nextRunAt).toBeGreaterThan(now)

    const created2 = await createSchedule(
      { cwd: proj, label: 'Gateway', projectId: 'p1', projectName: 'Gateway' },
      { cron: '30 8 * * *', prompt: 'Summarize overnight logs', recurring: false },
      now,
    )
    expect(created2.projectId).toBe('p1')
    expect(created2.recurring).toBe(false)

    const listed = await listSchedules(
      [
        { cwd: ws, label: 'workspace' },
        { cwd: proj, label: 'Gateway', projectId: 'p1', projectName: 'Gateway' },
        // duplicate target should be deduplicated
        { cwd: ws, label: 'workspace-dup' },
      ],
      now,
    )
    expect(listed.map(s => s.id)).toEqual([created2.id, created1.id])

    const updated = await updateSchedule(
      { cwd: ws, label: 'workspace' },
      created1.id,
      { cron: '15 10 * * *', prompt: 'Check CI and release notes', recurring: false },
      now,
    )
    expect(updated.cron).toBe('15 10 * * *')
    expect(updated.prompt).toBe('Check CI and release notes')
    expect(updated.recurring).toBe(false)

    await deleteSchedule(ws, created1.id)
    const afterDelete = await listSchedules([{ cwd: ws, label: 'workspace' }], now)
    expect(afterDelete).toEqual([])
  })

  it('rejects invalid cron expressions, blank prompts, and modifications to permanent tasks', async () => {
    const ws = tempDir()
    await expect(
      createSchedule({ cwd: ws, label: 'ws' }, { cron: 'not-a-cron', prompt: 'hi' }),
    ).rejects.toMatchObject({ status: 400 })

    await expect(
      createSchedule({ cwd: ws, label: 'ws' }, { cron: '0 9 * * *', prompt: '   ' }),
    ).rejects.toMatchObject({ status: 400 })

    mkdirSync(join(ws, '.claude'), { recursive: true })
    writeFileSync(
      join(ws, '.claude', 'scheduled_tasks.json'),
      JSON.stringify({
        tasks: [
          {
            id: 'perm0001',
            cron: '0 8 * * *',
            prompt: 'Built-in morning check-in',
            createdAt: 1000,
            recurring: true,
            permanent: true,
          },
        ],
      }),
    )

    try {
      await deleteSchedule(ws, 'perm0001')
      throw new Error('expected 403')
    } catch (err) {
      expect(err).toBeInstanceOf(ScheduleError)
      expect((err as ScheduleError).status).toBe(403)
    }

    await expect(
      updateSchedule({ cwd: ws, label: 'ws' }, 'perm0001', { prompt: 'hijack' }),
    ).rejects.toMatchObject({ status: 403 })

    await expect(deleteSchedule(ws, 'missing')).rejects.toMatchObject({ status: 404 })
  })

  it('isolates scheduler lock ownership and release across multiple directories in the same process', async () => {
    const { tryAcquireSchedulerLock, releaseSchedulerLock } = await import('../utils/cronTasksLock.js')
    const { existsSync } = await import('fs')
    const dirA = tempDir('lock-a-')
    const dirB = tempDir('lock-b-')

    expect(await tryAcquireSchedulerLock({ dir: dirA, lockIdentity: 'srv:a' })).toBe(true)
    expect(await tryAcquireSchedulerLock({ dir: dirB, lockIdentity: 'srv:b' })).toBe(true)
    expect(existsSync(join(dirA, '.claude', 'scheduled_tasks.lock'))).toBe(true)
    expect(existsSync(join(dirB, '.claude', 'scheduled_tasks.lock'))).toBe(true)

    // Releasing dirA must only release dirA; dirB's lock remains intact and owned by srv:b.
    await releaseSchedulerLock({ dir: dirA, lockIdentity: 'srv:a' })
    expect(existsSync(join(dirA, '.claude', 'scheduled_tasks.lock'))).toBe(false)
    expect(existsSync(join(dirB, '.claude', 'scheduled_tasks.lock'))).toBe(true)
    // Cleanup registry must still release dirB when explicitly called or on process cleanup.
    const { runCleanupFunctions } = await import('../utils/cleanupRegistry.js')
    await runCleanupFunctions()
    expect(existsSync(join(dirB, '.claude', 'scheduled_tasks.lock'))).toBe(false)
  })
})
