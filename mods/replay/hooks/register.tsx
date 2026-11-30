import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'

import type { Step, View } from '../types'
import { applied, head, relative, step } from './diff'

// Replay only watches. It records each Edit and Write that ran, and never
// blocks, changes or delays one. Nothing opens by itself: the hint, the Replay
// button and /replay are the only ways in.

const PANE = 'replay'
const MAX_STEPS = 100
const EMPTY: View = { steps: [], index: 0, isOpen: false, inBand: false, isFresh: false }
const view = atom({ plugin: 'replay', key: 'view' } as const, EMPTY)

// The edits of the turn in progress. A reload starts this over, which costs
// that one turn's replay.
let pending: Step[] = []

const quietly = (p: Promise<unknown>) => p.catch(() => undefined)
const ran = (result: ToolCallResult) => result.deny === undefined && result.isError !== true
// A subagent's turn carries its id. Read loosely: older engines leave the field off turn.start.
const isMainLoop = (e: object) => (e as { agentId?: string }).agentId === undefined

async function textOf($: EngineInterface, path: string): Promise<string | undefined> {
  const text = await $.fs.read(path).catch(() => undefined)
  return typeof text === 'string' ? text : undefined
}

async function keep($: EngineInterface, path: string, make: (file: string) => Step) {
  if (pending.length >= MAX_STEPS) return
  const cwd = await $.session.cwd().catch(() => '')
  pending.push(make(cwd ? relative(cwd, path) : path))
}

async function open($: EngineInterface): Promise<boolean> {
  if (!(await read($, view)).steps.length) return false
  // No surface placed the pane (a narrow terminal, a surface with no panes):
  // the band draws the step in its place.
  const placed = await $.ui.open({ id: PANE, title: 'Replay', focus: true, closeOnEscape: true })
  await update($, view, v => ({ ...v, index: 0, isOpen: true, inBand: !placed.isPlaced, isFresh: false }))
  return true
}

async function shut($: EngineInterface) {
  await update($, view, v => ({ ...v, isOpen: false, inBand: false }))
  await $.ui.close({ id: PANE })
}

type Elements = ReturnType<EngineInterface['ui']['resolve']>

// One step: the file, what changed, the diff, and the way to the next one.
// `rows` is set in the band, where the room is short and no hotkey is safe.
function draw($: EngineInterface, els: Elements, v: View, rows?: number) {
  const { Box, Text, Button, Code } = els
  const at = Math.min(v.index, v.steps.length - 1)
  const s = v.steps[at]
  const go = (to: number) => quietly(update($, view, x => ({ ...x, index: Math.max(0, Math.min(to, x.steps.length - 1)) })))
  const inPane = rows === undefined
  return (
    <Box flexDirection="column">
      <Text bold>{`Step ${at + 1} of ${v.steps.length} · ${s.file}`}</Text>
      <Text dimColor>{`${s.tool}${s.note ? `, ${s.note}` : ''} · +${s.added} -${s.removed}`}</Text>
      {s.hunks === '' ? (
        <Text dimColor>No line changes.</Text>
      ) : inPane ? (
        <Code source={s.hunks} format="diff" path={s.file} />
      ) : (
        <Code source={head(s.hunks, rows)} language="diff" wrap="truncate-end" />
      )}
      {s.cut > 0 && <Text dimColor>{`${s.cut} more diff lines are not kept`}</Text>}
      <Box flexDirection="row" gap={2}>
        <Button key="prev" label="Prev" {...(inPane ? { hotkey: 'p' } : {})} onPress={() => go(at - 1)} />
        <Button key="next" label="Next" {...(inPane ? { hotkey: 'n' } : {})} onPress={() => go(at + 1)} />
        <Button key="close" label="Close" {...(inPane ? { hotkey: 'c' } : {})} onPress={() => quietly(shut($))} />
      </Box>
    </Box>
  )
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'replay', description: "Step through the last turn's file edits, one diff at a time" })
    return next(e)
  })

  on('command.run', { command: 'replay' }, async $ => ({
    text: (await open($)) ? `Replay: ${(await read($, view)).steps.length} edits` : 'Replay: no edits recorded yet.',
  }))

  // The file is read before the call, the step is kept after it, and only for
  // a call that ran: a denied or failed edit changed nothing.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const before = await textOf($, e.file_path)
    const result = await next(e)
    if (!ran(result)) return result
    await quietly(
      keep($, e.file_path, file => {
        const note = e.replace_all ? 'replace all' : ''
        const after = before === undefined ? undefined : applied(before, e.old_string, e.new_string, e.replace_all === true)
        // Unread, or the old text is not in the file as read: diff the call's own two texts.
        return before === undefined || after === undefined || after === before
          ? step('Edit', file, note, e.old_string, e.new_string)
          : step('Edit', file, note, before, after)
      }),
    )
    return result
  })

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const before = await textOf($, e.file_path)
    const result = await next(e)
    if (!ran(result)) return result
    await quietly(keep($, e.file_path, file => step('Write', file, before === undefined ? 'new file' : 'rewrite', before ?? '', e.content)))
    return result
  })

  // A subagent's edits belong to the main turn that started it.
  on('turn.start', async ($, e, next) => {
    if (isMainLoop(e)) {
      pending = []
      await quietly(update($, view, v => (v.isFresh ? { ...v, isFresh: false } : v)))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (!isMainLoop(e) || !pending.length) return result
    const steps = pending
    pending = []
    await quietly(update($, view, v => ({ ...v, steps, index: 0, isFresh: true })))
    return result
  })

  // The engine's own band and every plugin's beneath stay; this row goes under them.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const v = await read($, view)
    const inBand = v.isOpen && v.inBand
    if (e.props.hasSurvey || !v.steps.length || (!inBand && (!v.isFresh || v.isOpen))) return next(e)
    const below = await next(e)
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    return (
      <Box flexDirection="column">
        {below}
        {inBand ? (
          draw($, els, v, Math.max(3, e.props.maxRows - 6))
        ) : (
          <Box flexDirection="row" gap={2}>
            <Text dimColor>{`${v.steps.length} ${v.steps.length === 1 ? 'edit' : 'edits'} in the last turn`}</Text>
            <Button key="replay" plain dimColor label="▶ Replay" onPress={() => quietly(open($))} />
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const v = await read($, view)
    const els = $.ui.resolve(e)
    return v.steps.length ? draw($, els, v) : <els.Text dimColor>No edits to replay.</els.Text>
  })

  // The person closed the pane (Escape, or the surface's own close).
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) await quietly(update($, view, v => ({ ...v, isOpen: false, inBand: false })))
    return next(e)
  })
}
