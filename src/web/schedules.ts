import { randomUUID } from 'crypto'
import { cronToHuman, parseCronExpression } from '../utils/cron.js'
import { type CronTask, nextCronRunMs, readCronTasks, removeCronTasks, writeCronTasks } from '../utils/cronTasks.js'

export const MAX_SCHEDULES_PER_DIR = 50
export const MAX_SCHEDULE_PROMPT_LEN = 8000

export type ScheduleTarget = {
  cwd: string
  label: string
  projectId?: string
  projectName?: string
}

export type ScheduleItem = {
  id: string
  cwd: string
  projectId?: string
  projectName?: string
  cron: string
  human: string
  prompt: string
  recurring: boolean
  permanent: boolean
  createdAt: number
  lastFiredAt?: number
  nextRunAt: number | null
}

function enrichTask(
  task: CronTask,
  target: ScheduleTarget,
  now: number,
): ScheduleItem {
  return {
    id: task.id,
    cwd: target.cwd,
    ...(target.projectId && { projectId: target.projectId }),
    ...(target.projectName && { projectName: target.projectName }),
    cron: task.cron,
    human: cronToHuman(task.cron),
    prompt: task.prompt,
    recurring: Boolean(task.recurring),
    permanent: Boolean(task.permanent),
    createdAt: task.createdAt,
    ...(typeof task.lastFiredAt === 'number' && { lastFiredAt: task.lastFiredAt }),
    nextRunAt: nextCronRunMs(task.cron, now),
  }
}

export class ScheduleError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export function validateCronAndPrompt(cron: string, prompt: string): { cron: string; prompt: string } {
  const cleanCron = cron.trim()
  if (!cleanCron || !parseCronExpression(cleanCron)) {
    throw new ScheduleError(400, 'Invalid 5-field cron expression')
  }
  const cleanPrompt = prompt.trim()
  if (!cleanPrompt) {
    throw new ScheduleError(400, 'Prompt is required')
  }
  if (cleanPrompt.length > MAX_SCHEDULE_PROMPT_LEN) {
    throw new ScheduleError(400, `Prompt exceeds ${MAX_SCHEDULE_PROMPT_LEN} characters`)
  }
  return { cron: cleanCron, prompt: cleanPrompt }
}

export async function listSchedules(
  targets: ScheduleTarget[],
  now = Date.now(),
): Promise<ScheduleItem[]> {
  const seen = new Set<string>()
  const uniqueTargets: ScheduleTarget[] = []
  for (const t of targets) {
    if (!t.cwd || seen.has(t.cwd)) continue
    seen.add(t.cwd)
    uniqueTargets.push(t)
  }
  const perDir = await Promise.all(
    uniqueTargets.map(async target => {
      const tasks = await readCronTasks(target.cwd)
      return tasks.map(task => enrichTask(task, target, now))
    }),
  )
  return perDir
    .flat()
    .sort((a, b) => {
      // Next-firing tasks first, then newest created
      if (a.nextRunAt !== null && b.nextRunAt !== null && a.nextRunAt !== b.nextRunAt) {
        return a.nextRunAt - b.nextRunAt
      }
      if (a.nextRunAt !== null && b.nextRunAt === null) return -1
      if (a.nextRunAt === null && b.nextRunAt !== null) return 1
      return b.createdAt - a.createdAt
    })
}

const dirWriteQueues = new Map<string, Promise<void>>()

async function withDirLock<T>(cwd: string, fn: () => Promise<T>): Promise<T> {
  const prev = dirWriteQueues.get(cwd) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  const queued = prev.then(() => gate)
  dirWriteQueues.set(cwd, queued)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (dirWriteQueues.get(cwd) === queued) dirWriteQueues.delete(cwd)
  }
}

export async function createSchedule(
  target: ScheduleTarget,
  input: { cron: string; prompt: string; recurring?: boolean },
  now = Date.now(),
): Promise<ScheduleItem> {
  const { cron, prompt } = validateCronAndPrompt(input.cron, input.prompt)
  return withDirLock(target.cwd, async () => {
    const existing = await readCronTasks(target.cwd)
    if (existing.length >= MAX_SCHEDULES_PER_DIR) {
      throw new ScheduleError(400, `Schedule limit reached (${MAX_SCHEDULES_PER_DIR} per folder)`)
    }
    const task: CronTask = {
      id: randomUUID().slice(0, 8),
      cron,
      prompt,
      createdAt: now,
      ...(input.recurring !== false ? { recurring: true } : {}),
    }
    await writeCronTasks([...existing, task], target.cwd)
    return enrichTask(task, target, now)
  })
}

export async function updateSchedule(
  target: ScheduleTarget,
  id: string,
  patch: { cron?: string; prompt?: string; recurring?: boolean },
  now = Date.now(),
): Promise<ScheduleItem> {
  return withDirLock(target.cwd, async () => {
    const existing = await readCronTasks(target.cwd)
    const idx = existing.findIndex(t => t.id === id)
    if (idx === -1) {
      throw new ScheduleError(404, 'Schedule not found')
    }
    const current = existing[idx]!
    if (current.permanent) {
      throw new ScheduleError(403, 'Built-in permanent schedules cannot be modified')
    }
    const nextCron = patch.cron !== undefined ? patch.cron : current.cron
    const nextPrompt = patch.prompt !== undefined ? patch.prompt : current.prompt
    const validated = validateCronAndPrompt(nextCron, nextPrompt)
    const nextRecurring = patch.recurring !== undefined ? patch.recurring : Boolean(current.recurring)
    const updated: CronTask = {
      ...current,
      cron: validated.cron,
      prompt: validated.prompt,
    }
    if (nextRecurring) updated.recurring = true
    else delete updated.recurring
    const nextList = [...existing]
    nextList[idx] = updated
    await writeCronTasks(nextList, target.cwd)
    return enrichTask(updated, target, now)
  })
}

export async function deleteSchedule(cwd: string, id: string): Promise<void> {
  return withDirLock(cwd, async () => {
    const existing = await readCronTasks(cwd)
    const match = existing.find(t => t.id === id)
    if (!match) {
      throw new ScheduleError(404, 'Schedule not found')
    }
    if (match.permanent) {
      throw new ScheduleError(403, 'Built-in permanent schedules cannot be deleted')
    }
    await removeCronTasks([id], cwd)
  })
}
