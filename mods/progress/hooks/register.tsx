import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'

import type { Agent, Factory, Shown, Task } from '../types'
import { type SpecFile, agentLine, census, created, factoryLine, factoryOf, fromTodos, hasWork, isOpenWork, merge, newest, running, tally, taskMark, updated } from './rules'

// Progress only watches. It reads the task tools' calls, the engine's agent
// list and the factory's spec files, and never blocks, changes or delays a call.

const PANE = 'progress'
// How often a running agent's time and context fill are read again.
const TICK_MS = 5000
// Rows of each kind the band draws when no surface places the pane.
const BAND_ROWS = 5

const tasks = atom({ plugin: 'progress', key: 'tasks' } as const, [] as Task[])
const agents = atom({ plugin: 'progress', key: 'agents' } as const, [] as Agent[])
const factory = atom({ plugin: 'progress', key: 'factory' } as const, null as Factory | null)
const now = atom({ plugin: 'progress', key: 'now' } as const, 0)
const shown = atom({ plugin: 'progress', key: 'shown' } as const, { isOpen: false, inBand: false } as Shown)

const quietly = (p: Promise<unknown>) => p.catch(() => undefined)
const ran = (result: ToolCallResult) => result.deny === undefined && result.isError !== true
// A subagent's call or turn carries its id. Read loosely: older engines leave the field off.
const isMainLoop = (e: object) => (e as { agentId?: string }).agentId === undefined

async function readAgents($: EngineInterface) {
  const [infos, at] = await Promise.all([$.agent.list(), $.clock.now()])
  await update($, agents, before => merge(before, infos, at))
  await update($, now, () => at)
}

async function textOf($: EngineInterface, path: string): Promise<string | undefined> {
  const text = await $.fs.read(path).catch(() => undefined)
  return typeof text === 'string' ? text : undefined
}

// The newest specs/<slug>/status.md under the session folder, and its tasks.md.
async function readFactory($: EngineInterface) {
  const specs = `${(await $.session.cwd()).replace(/\\/g, '/')}/specs`
  const entries = await $.fs.list(specs).catch(() => [])
  const found = await Promise.all(
    entries
      .filter(x => x.kind === 'dir')
      .map(async (dir): Promise<SpecFile | undefined> => {
        const stat = await $.fs.stat(`${specs}/${dir.name}/status.md`).catch(() => undefined)
        return stat ? { slug: dir.name, mtimeMs: stat.mtimeMs } : undefined
      }),
  )
  const spec = newest(found.filter((f): f is SpecFile => f !== undefined))
  const status = spec && (await textOf($, `${specs}/${spec.slug}/status.md`))
  const list = spec && (await textOf($, `${specs}/${spec.slug}/tasks.md`))
  await update($, factory, () => (spec && status !== undefined ? factoryOf(spec.slug, status, list ?? '') : null))
}

async function open($: EngineInterface) {
  await quietly(readAgents($))
  // No surface placed the pane: the band draws the list in its place.
  const placed = await $.ui.open({ id: PANE, title: 'Progress', closeOnEscape: true })
  await update($, shown, () => ({ isOpen: true, inBand: !placed.isPlaced }))
}

async function shut($: EngineInterface) {
  await update($, shown, () => ({ isOpen: false, inBand: false }))
  await $.ui.close({ id: PANE })
}

type Elements = ReturnType<EngineInterface['ui']['resolve']>
type State = { tasks: Task[]; agents: Agent[]; factory: Factory | null; now: number }

const state = async ($: EngineInterface): Promise<State> => {
  const [t, a, f, at] = await Promise.all([read($, tasks), read($, agents), read($, factory), read($, now)])
  return { tasks: t, agents: a, factory: f, now: at }
}

// The whole list: the factory spec, each task, each agent. `rows` is set in
// the band, where the room is short.
function draw($: EngineInterface, els: Elements, s: State, rows?: number) {
  const { Box, Text, Button, Progress } = els
  const count = tally(s.tasks)
  const taskRows = rows === undefined ? s.tasks : s.tasks.filter(t => t.status !== 'completed').slice(0, rows)
  const agentRows = rows === undefined ? s.agents : s.agents.slice(-rows)
  return (
    <Box flexDirection="column">
      {s.factory !== null && <Text bold>{factoryLine(s.factory)}</Text>}
      {s.factory !== null && s.factory.total > 0 && (
        <Progress label="Spec tasks" value={s.factory.done} max={s.factory.total} valueText={`${s.factory.done} of ${s.factory.total}`} />
      )}
      {count.total > 0 && <Progress label="Tasks" value={count.done} max={count.total} valueText={`${count.done} of ${count.total}`} />}
      {taskRows.map(t => (
        <Text bold={t.status === 'in_progress'} dimColor={t.status === 'completed'}>{`${taskMark(t.status)} ${t.subject}`}</Text>
      ))}
      {s.agents.length > 0 && <Text bold>{`Agents · ${census(s.agents)}`}</Text>}
      {agentRows.map(a => (
        <Box flexDirection="column">
          <Text>{agentLine(a, s.now)}</Text>
          {a.doing !== '' && <Text dimColor>{`  ${a.doing}`}</Text>}
          {a.window !== undefined && a.window > 0 && (
            <Progress label="  context" value={a.tokens} max={a.window} valueText={`${Math.round((100 * a.tokens) / a.window)}%`} />
          )}
        </Box>
      ))}
      {count.total === 0 && s.agents.length === 0 && s.factory === null && <Text dimColor>Nothing in progress.</Text>}
      <Button key="close" label="Close" onPress={() => quietly(shut($))} />
    </Box>
  )
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'progress', description: 'Show the tasks, the factory stage and each agent of this session' })
    const result = await next(e)
    await quietly(readFactory($))
    // Quiet while no agent runs: nothing is read and nothing redraws.
    $.clock.every(TICK_MS, () => {
      void quietly(read($, agents).then(list => (running(list) > 0 ? readAgents($) : undefined)))
    })
    return result
  })

  on('command.run', { command: 'progress' }, async $ => {
    await open($)
    return { text: 'Progress opened.' }
  })

  // The task list is the main loop's: a subagent's own list is its own business.
  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const result = await next(e)
    if (isMainLoop(e) && ran(result)) await quietly(update($, tasks, () => fromTodos(e.todos)))
    return result
  })

  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const result = await next(e)
    const task = ran(result) ? (result.result as { task?: { id?: unknown; subject?: unknown } } | undefined)?.task : undefined
    const id = task?.id
    if (isMainLoop(e) && typeof id === 'string') {
      await quietly(update($, tasks, list => created(list, id, typeof task?.subject === 'string' ? task.subject : e.subject)))
    }
    return result
  })

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const result = await next(e)
    if (isMainLoop(e) && ran(result)) {
      await quietly(update($, tasks, list => updated(list, { taskId: e.taskId, status: e.status, subject: e.subject })))
    }
    return result
  })

  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    await quietly(readAgents($))
    return result
  })

  on('agent.report', async ($, e, next) => {
    const result = await next(e)
    await quietly(readAgents($))
    return result
  })

  // A new request starts clean: a finished task list and finished agents go.
  on('turn.start', async ($, e, next) => {
    if (isMainLoop(e)) {
      await quietly(update($, tasks, list => (isOpenWork(list) ? list : [])))
      await quietly(update($, agents, list => (running(list) > 0 ? list : [])))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await quietly(readAgents($))
    if (isMainLoop(e)) await quietly(readFactory($))
    return result
  })

  // The engine's own band and every plugin's beneath stay; this row goes under them.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const [s, where] = await Promise.all([state($), read($, shown)])
    const inBand = where.isOpen && where.inBand
    if (e.props.hasSurvey || (!inBand && (where.isOpen || !hasWork(s.tasks, s.agents, s.factory)))) return next(e)
    const below = await next(e)
    const els = $.ui.resolve(e)
    const { Box, Text, Button, Progress } = els
    const count = tally(s.tasks)
    const hasTasks = isOpenWork(s.tasks)
    return (
      <Box flexDirection="column">
        {below}
        {inBand ? (
          draw($, els, s, BAND_ROWS)
        ) : (
          <Box flexDirection="row" gap={2}>
            {s.factory !== null && <Text dimColor>{factoryLine(s.factory)}</Text>}
            {hasTasks && <Progress label="Tasks" value={count.done} max={count.total} valueText={`${count.done} of ${count.total}`} />}
            {hasTasks && count.current !== undefined && <Text dimColor>{count.current}</Text>}
            {s.agents.length > 0 && <Text dimColor>{`agents: ${census(s.agents)}`}</Text>}
            <Button key="progress" plain dimColor label="▸ Details" onPress={() => quietly(open($))} />
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => draw($, $.ui.resolve(e), await state($)))

  // The person closed the pane (Escape, or the surface's own close).
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) await quietly(update($, shown, () => ({ isOpen: false, inBand: false })))
    return next(e)
  })
}
