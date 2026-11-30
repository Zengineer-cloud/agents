import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Handoff, Meter } from '../types'
import {
  HANDOFF_COMMAND,
  averageGrowth,
  barSvg,
  compact,
  compactInstructions,
  contextLevel,
  crossed,
  gauge,
  handoffPath,
  handoffPrompt,
  lastDelta,
  limitLevel,
  limitRow,
  marks,
  readPrompt,
  signed,
  stageOf,
  toneOf,
  turnsLeft,
  warning,
  zoneGlyph,
  zoneName,
} from './rules'

const meter = atom({ plugin: 'context-meter', key: 'meter' } as const, null as Meter | null)
// The highest warning stage already shown; kept in state so a reload doesn't repeat a toast.
const warned = atom({ plugin: 'context-meter', key: 'warned' } as const, 0)
const handoff = atom({ plugin: 'context-meter', key: 'handoff' } as const, null as Handoff | null)

const PHASE_TEXT: Record<Handoff['phase'], string> = {
  queued: 'handoff queued: it starts when this turn ends',
  writing: 'handoff 1/3: Claude writes the doc',
  clearing: 'handoff 2/3: clearing the context',
  reading: 'handoff 3/3: Claude reads the doc back',
}

// A handoff never runs on its own: the person presses Handoff or types
// `/handoff`. And it touches nothing outside its own chat: the state it needs
// across the `/clear` lives in this module, which the process keeps while the
// session id changes. `$.store` is one file shared by every open chat of every
// project, so nothing of the handoff goes there.
type Pending = { path: string; at: number }
// The read-back a `/clear` chain still owes, until it is sent or picked up.
let pending: Pending | undefined
// When this chat last cleared: a dumb-zone crossing soon after says the
// baseline itself is too large, which no handoff can fix.
let lastClearAt = 0
const SOON_AFTER_MS = 10 * 60_000

const quietly = (p: Promise<unknown>) => p.catch(() => undefined)
const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

// The context fill and the rate limits, cheap enough for every tool call.
// `tokensHint` stands in when the engine has no count yet (right after a compaction).
async function refresh($: EngineInterface, isTurnEnd: boolean, tokensHint?: number) {
  const usage = await $.session.usage()
  const limits = usage.rateLimits.map(l => ({ kind: l.kind, percent: l.percentUsed, resetsAt: l.resetsAt }))
  // Always the model's full window: the percent is a share of it, whatever
  // window the session happens to compact at.
  const { window } = usage.context
  if (!(window > 0)) return
  const tokens = usage.context.tokens ?? tokensHint
  const percent = tokens === undefined ? undefined : Math.round((tokens / window) * 100)
  await update($, meter, prev => {
    const history = [...(prev?.history ?? [])]
    if (isTurnEnd && tokens !== undefined) {
      history.push(tokens)
      if (history.length > 12) history.shift()
    }
    return { tokens: tokens ?? 0, window, percent: percent ?? 0, history, limits }
  })
  if (tokens === undefined || percent === undefined) return
  const m = marks(window)
  // Decided inside the update, so two refreshes in flight (parallel tool calls)
  // cannot both see the old value and both toast.
  let level: number | undefined
  await update($, warned, prev => {
    const alert = crossed(stageOf(tokens, m), prev)
    level = alert.level
    return alert.warned
  })
  if (level === undefined) return
  $.ui.toast(warning(level, { tokens, window, percent }, m), { timeoutMs: 12000 })
  if (level >= 2 && lastClearAt > 0 && (await $.clock.now()) - lastClearAt < SOON_AFTER_MS) {
    $.ui.toast(`Already past ${compact(m.dumb)} right after a handoff: the baseline is too large. Shrink the doc, memory files or MCP tools before the next one.`)
  }
}

// The handoff, step 1: ask for the doc, as a turn of its own once the session is idle.
async function beginHandoff($: EngineInterface) {
  const m = await read($, meter)
  const root = await $.session.root()
  const now = await $.clock.now()
  const path = handoffPath(root, await $.session.id(), now)
  // The folder ignores itself: handoff docs are working notes, never commits.
  await quietly($.fs.write(`${path.slice(0, path.lastIndexOf('/'))}/.gitignore`, '*\n'))
  await update($, handoff, () => ({ phase: 'writing' as const, path, since: now, waited: 0 }))
  const r = { tokens: m?.tokens ?? 0, window: m?.window ?? 0, percent: m?.percent ?? 0 }
  void $.prompt.submit({ text: handoffPrompt(path, r) }).catch(async err => {
    $.ui.toast(`The handoff did not start: ${message(err)}`)
    await update($, handoff, () => null)
  })
}

// Step 2, at the end of the doc's turn: a fresh context, then step 3. At the end
// of the read-back turn: done.
async function advanceHandoff($: EngineInterface, isAborted: boolean) {
  const job = await read($, handoff)
  if (job?.phase === 'reading') return void (await update($, handoff, () => null))
  if (job?.phase !== 'writing' || !job.path) return
  const path = job.path
  if (isAborted) {
    $.ui.toast(`The handoff stopped with the turn: the context was kept. Press Handoff to try again.`)
    return void (await update($, handoff, () => null))
  }
  const st = await $.fs.stat(path).catch(() => undefined)
  // Two seconds of slack between the engine's clock and the file system's.
  if (st?.kind === 'file' && st.mtimeMs >= (job.since ?? 0) - 2000) {
    await update($, handoff, () => ({ ...job, phase: 'clearing' as const }))
    // Not awaited: the commands wait for the idle session, which this hook holds.
    void quietly(resetContext($, path))
    return
  }
  // A prompt queued earlier may run first: wait one more turn, then give up.
  if ((job.waited ?? 0) < 1) return void (await update($, handoff, () => ({ ...job, waited: (job.waited ?? 0) + 1 })))
  $.ui.toast(`No handoff doc at ${path}, so the context was kept. Press Handoff to try again.`)
  await update($, handoff, () => null)
}

// Steps 2 and 3: `/clear` (or `/compact` with the doc named, where `/clear` is
// refused), then the read-back prompt. Each runs as if typed, queued until the
// session is idle. `/clear` starts a new session with empty state and no
// session.start, so the path rides this chain and the meter refills here. The
// module keeps the job too: should this chain die with the old session, the
// first prompt of the new one picks the read-back up (see prompt.submit).
async function resetContext($: EngineInterface, path: string) {
  const at = await $.clock.now()
  pending = { path, at }
  let how: 'cleared' | 'compacted' = 'cleared'
  try {
    await $.command.run({ command: 'clear', args: '' })
    lastClearAt = at
  } catch {
    how = 'compacted'
    try {
      await $.command.run({ command: 'compact', args: compactInstructions(path) })
    } catch (err) {
      // A refusal shows as a toast, never silence.
      $.ui.toast(`/compact did not run: ${message(err)}. The context was kept; the doc is at ${path}.`)
      pending = undefined
      return void (await update($, handoff, () => null))
    }
  }
  await update($, handoff, () => ({ phase: 'reading' as const, path }))
  await quietly(refresh($, false))
  // The new session knows no slash commands of this plugin yet.
  await quietly($.command.register(HANDOFF_COMMAND))
  try {
    await $.prompt.submit({ text: readPrompt(path, how) })
    pending = undefined
  } catch (err) {
    $.ui.toast(`The read-back did not start: ${message(err)}. The doc is at ${path}.`)
    await update($, handoff, () => null)
  }
}

// A read-back this chat still owes from a session that ended before it ran, if recent.
async function pendingReadBack($: EngineInterface): Promise<Pending | undefined> {
  if (pending === undefined) return undefined
  if ((await $.clock.now()) - pending.at > 30 * 60_000) {
    pending = undefined
    return undefined
  }
  return pending
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    // A new process (a `/clear` raises no session.start): nothing is owed yet.
    pending = undefined
    lastClearAt = 0
    await quietly($.command.register(HANDOFF_COMMAND))
    await quietly(refresh($, false))
    return result
  })

  // `/handoff`: the Handoff button as a typed command, at any fill. A prompt
  // cannot be submitted from inside a command's own hook, so a timer does it next.
  on('command.run', { command: HANDOFF_COMMAND.name }, async ($) => {
    const job = await read($, handoff)
    if (job !== null && job.phase !== 'queued') return { text: `A handoff is already running (${PHASE_TEXT[job.phase]}).` }
    await update($, handoff, () => ({ phase: 'queued' as const }))
    $.clock.after(0, () => quietly(beginHandoff($)))
    return { text: 'Handoff: Claude writes the state doc, then the context is cleared and the doc read back.' }
  })

  // Live during a turn: each finished main-loop tool call follows a fresh API
  // response. Subagents have their own context.
  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    // Not awaited, so the meter never holds up a tool result.
    if (e.agentId === undefined) void quietly(refresh($, false))
    return result
  })

  // The engine pushes a measurement when a rate-limit window moves a whole
  // point, so the limits refill after a reset without waiting for a tool call.
  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    if (e.changed.includes('rateLimits')) void quietly(refresh($, false))
    return result
  })

  // The person's own prompt while a handoff runs: the doc is already written, so
  // Claude adds what this exchange changes. In a session that `/clear` started
  // without finishing the read-back, the first prompt carries the read-back.
  on('prompt.submit', async ($, e, next) => {
    // Typed at the terminal, or sent by the Desktop app (`sdk`); never a plugin's own.
    if (e.origin.kind !== 'composer' && e.origin.kind !== 'sdk') return next(e)
    const job = await read($, handoff)
    if (job?.path && (job.phase === 'writing' || job.phase === 'clearing')) {
      return next({
        ...e,
        context: [
          ...(e.context ?? []),
          `A handoff doc for this session was just written to ${job.path}, and the context is about to be cleared. After you answer, append a short note on this exchange to that doc so nothing is lost.`,
        ],
      })
    }
    const left = job === null ? await pendingReadBack($) : undefined
    if (left === undefined) return next(e)
    pending = undefined
    await update($, handoff, () => ({ phase: 'reading' as const, path: left.path }))
    return next({ ...e, context: [...(e.context ?? []), readPrompt(left.path, 'cleared')] })
  })

  // A compaction ends no turn: record its drop and redraw at once. The engine
  // has no count until the next response, so the compaction's own stands in.
  // The compaction itself is the engine's: this hook never holds or starts one.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && result.skip === undefined) void quietly(refresh($, true, result.tokensAfter))
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    // Subagents have their own context; only the main conversation counts here.
    if (e.agentId === undefined) {
      await quietly(advanceHandoff($, e.isAborted || e.reason !== 'answer'))
      await quietly(refresh($, true))
      if ((await read($, handoff))?.phase === 'queued') await quietly(beginHandoff($))
    }
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const m = await read($, meter)
    if (e.props.hasSurvey || m === null) return next(e)

    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    // The terminal draws no images; every other surface draws the bar as SVG.
    const Svg = e.surface !== 'terminal' && 'Svg' in els ? els.Svg : undefined
    const job = await read($, handoff)
    const wide = e.props.bodyColumns >= 90
    const mk = marks(m.window)
    const color = contextLevel(m.tokens, mk)
    const isDumb = m.tokens >= mk.dumb
    const delta = lastDelta(m.history)
    // Before the dumb zone, count down to it: the point to hand off.
    const left = isDumb ? undefined : turnsLeft(m.tokens, mk.dumb, averageGrowth(m.history))
    // The engine's own band (and any plugin's beneath) stays; this one goes under it.
    const below = await next(e)

    // Doc, fresh context, read-back, only when the person asks. Offered at any
    // fill, so a natural break can take it early; quiet before the dumb zone, a
    // button inside it.
    const handoffButton =
      !e.props.isWorking && (job === null || job.phase === 'queued') ? (
        <Button
          key="handoff"
          {...(isDumb ? {} : { plain: true as const, dimColor: true })}
          label={isDumb ? 'Handoff' : '⇥ Handoff'}
          onPress={() => quietly(beginHandoff($))}
        />
      ) : null

    // What the context is doing: a handoff's phase while one runs, else the
    // growth and the countdown.
    const trend = job
      ? PHASE_TEXT[job.phase]
      : [delta !== undefined ? `${signed(delta)} last turn` : undefined, left !== undefined ? `≈${left} turns to the handoff` : undefined]
          .filter(Boolean)
          .join(' · ')
    const zone = zoneName(m.tokens, mk)
    // The zone as a colored shape and a plain word: the word carries the
    // meaning, so it keeps the text color's contrast in every theme.
    const glyph = <Text color={color}>{zoneGlyph(zone)}</Text>
    // The account's rate limits: each window's name and percent, and where
    // there is room, its reset. The figure is text; the color only adds to it.
    const now = await $.clock.now()
    const limits = (m.limits ?? []).map(l => limitRow(l, now))

    // Where the surface draws images, two quiet lines: the figures as text with
    // a thin bar, and under them the zone and trend with Handoff at the right.
    // In the terminal, one row.
    const band = Svg ? (
      <Box flexDirection="column">
        <Box flexDirection="row" alignItems="center" gap={2} flexWrap="wrap">
          <Text>
            <Text bold>{compact(m.tokens)}</Text>
            {` / ${compact(m.window)}`}
          </Text>
          <Svg
            key="card"
            alt={`Context ${m.percent}% full, ${compact(m.tokens)} of ${compact(m.window)} tokens`}
            source={barSvg({
              ratio: m.tokens / m.window,
              tone: toneOf(color),
              width: 260,
              ticks: [mk.fading / m.window, mk.dumb / m.window],
            })}
          />
          <Text bold>{`${m.percent}%`}</Text>
          {limits.map(l => {
            const level = limitLevel(l.percent)
            return (
              <Text key={`limit-${l.name}`}>
                <Text dimColor>{`${l.name} `}</Text>
                <Text bold {...(level ? { color: level } : {})}>{`${l.percent}%`}</Text>
                <Text dimColor>{l.reset ? ` · ${l.reset}` : ''}</Text>
              </Text>
            )
          })}
        </Box>
        {/* The solid Handoff button is taller than a line of text: without a row of
            space above, it rises into the figures and crowds the last limit. */}
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={2} {...(isDumb && handoffButton ? { marginTop: 1 } : {})}>
          <Text>
            {glyph}
            {` ${zone.charAt(0).toUpperCase()}${zone.slice(1)}`}
            <Text dimColor>{trend ? ` · ${trend}` : ''}</Text>
          </Text>
          {handoffButton}
        </Box>
      </Box>
    ) : (
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        <Text>
          <Text color={color}>{gauge(m.tokens, m.window, wide ? 24 : 12).filled}</Text>
          <Text dimColor>{gauge(m.tokens, m.window, wide ? 24 : 12).empty}</Text>
        </Text>
        <Text bold>{m.percent}%</Text>
        {glyph}
        <Text>{zone}</Text>
        <Text dimColor>
          {compact(m.tokens)}/{compact(m.window)}
          {trend ? ` · ${trend}` : ''}
          {limits.map(l => ` · ${l.name} ${l.percent}%`).join('')}
        </Text>
        {handoffButton}
      </Box>
    )

    return (
      <Box flexDirection="column">
        {below}
        {band}
      </Box>
    )
  })
}
