// Pure rules for the progress view: how the task tools change the list, how the
// engine's agents become rows, how a factory spec reads, and the words for each.
// No `$`, so `claude plugin test` runs them directly.

import type { Agent, Factory, Task } from '../types'

// ── tasks ─────────────────────────────────────────────────────────────────────
type Status = Task['status']
const isStatus = (s: unknown): s is Status => s === 'pending' || s === 'in_progress' || s === 'completed'

// TodoWrite replaces the whole list.
export const fromTodos = (todos: readonly { content: string; status: string }[]): Task[] =>
  todos.map((t, i) => ({ id: String(i + 1), subject: t.content, status: isStatus(t.status) ? t.status : 'pending' }))

export const created = (tasks: Task[], id: string, subject: string): Task[] =>
  tasks.some(t => t.id === id) ? tasks : [...tasks, { id, subject, status: 'pending' }]

// TaskUpdate changes one task; `deleted` takes it out.
export function updated(tasks: Task[], change: { taskId: string; status?: string; subject?: string }): Task[] {
  if (change.status === 'deleted') return tasks.filter(t => t.id !== change.taskId)
  return tasks.map(t =>
    t.id !== change.taskId ? t : { ...t, subject: change.subject ?? t.subject, status: isStatus(change.status) ? change.status : t.status },
  )
}

export function tally(tasks: Task[]): { done: number; total: number; current?: string } {
  return {
    done: tasks.filter(t => t.status === 'completed').length,
    total: tasks.length,
    current: (tasks.find(t => t.status === 'in_progress') ?? tasks.find(t => t.status === 'pending'))?.subject,
  }
}

export const isOpenWork = (tasks: Task[]) => tasks.some(t => t.status !== 'completed')

// A mark beside each task, so its state never depends on color.
export const taskMark = (status: Status) => (status === 'completed' ? '✓' : status === 'in_progress' ? '▸' : '○')

// ── agents ────────────────────────────────────────────────────────────────────
// The fields of the engine's AgentInfo this mod reads.
export type Info = {
  id: string
  name?: string
  type: string
  description: string
  label: string
  status: Agent['status']
  startTime: number
  model?: string
  tokenCount: number
  contextWindowSize?: number
}

const MAX_AGENTS = 20
const isLive = (status: Agent['status']) => status === 'pending' || status === 'running' || status === 'waiting' || status === 'idle'

// The engine's list, with the agents it has since dropped kept as they were
// last seen. An agent first seen not live gets its end time.
export function merge(before: Agent[], infos: readonly Info[], now: number): Agent[] {
  const seen = new Set(infos.map(i => i.id))
  const current = infos.map((i): Agent => {
    const old = before.find(a => a.id === i.id)
    return {
      id: i.id,
      name: i.name ?? i.type,
      model: i.model ?? '',
      status: i.status,
      // Until an agent reports progress its label is its description.
      doing: (i.label || i.description).split('\n')[0].trim(),
      startedAt: i.startTime,
      endedAt: isLive(i.status) ? undefined : (old?.endedAt ?? now),
      tokens: i.tokenCount,
      window: i.contextWindowSize,
    }
  })
  // Dropped by the engine while it still looked live: it ended.
  const gone = before
    .filter(a => !seen.has(a.id))
    .map(a => (isLive(a.status) ? { ...a, status: 'completed' as const, endedAt: a.endedAt ?? now } : a))
  return [...gone, ...current].slice(-MAX_AGENTS)
}

export const running = (agents: Agent[]) => agents.filter(a => isLive(a.status)).length

// "2 running · 1 done · 1 failed"; a part with nothing to count is left out.
export function census(agents: Agent[]): string {
  const live = running(agents)
  const failed = agents.filter(a => a.status === 'failed' || a.status === 'killed').length
  const done = agents.length - live - failed
  return [live && `${live} running`, done && `${done} done`, failed && `${failed} failed`].filter(Boolean).join(' · ')
}

export const agentMark = (status: Agent['status']) =>
  status === 'completed' ? '✓' : status === 'failed' || status === 'killed' ? '✕' : status === 'running' ? '●' : '○'

// 48s, 2m14s, 1h02m
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

export const agentLine = (a: Agent, now: number) =>
  [`${agentMark(a.status)} ${a.name}`, a.model, a.status, elapsed((a.endedAt ?? now) - a.startedAt)].filter(Boolean).join(' · ')

// ── factory ───────────────────────────────────────────────────────────────────
export type SpecFile = { slug: string; mtimeMs: number }

export const newest = (files: SpecFile[]) => files.reduce<SpecFile | undefined>((a, b) => (a && a.mtimeMs >= b.mtimeMs ? a : b), undefined)

// `stage:` in the front matter of specs/<slug>/status.md.
export const stageOf = (status: string) => /^stage:[ \t]*([a-z]+)/m.exec(status)?.[1]

// The checkboxes of specs/<slug>/tasks.md.
export function boxes(tasks: string): { done: number; total: number } {
  const marks = [...tasks.matchAll(/^[ \t]*- \[([ xX])\]/gm)].map(m => m[1])
  return { done: marks.filter(m => m !== ' ').length, total: marks.length }
}

// A spec that is done has nothing in progress.
export function factoryOf(slug: string, status: string, tasks: string): Factory | null {
  const stage = stageOf(status)
  return stage && stage !== 'done' ? { slug, stage, ...boxes(tasks) } : null
}

export const factoryLine = (f: Factory) => `factory ${f.slug} · ${f.stage}${f.total ? ` · ${f.done} of ${f.total} tasks` : ''}`

// ── the row ───────────────────────────────────────────────────────────────────
// Nothing to show, no row: no open task, no agent running, no spec in progress.
export const hasWork = (tasks: Task[], agents: Agent[], factory: Factory | null) =>
  isOpenWork(tasks) || running(agents) > 0 || factory !== null
