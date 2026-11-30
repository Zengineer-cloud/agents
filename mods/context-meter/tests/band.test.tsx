import type { On, RenderPropsOf, SessionUsage } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// A 200k window: the marks are 70k (fading) and 100k (dumb zone, where the Handoff button turns solid).
const usage = (percent: number, rateLimits: SessionUsage['rateLimits'] = []): SessionUsage => ({
  startedAt: 0,
  context: { tokens: percent * 2000, window: 200_000, percent },
  rateLimits,
})

// Claude Code 2.1.330 requires `isCollapsed`; older declarations do not know it.
// Built as a value first, so the older ones do not refuse the extra prop.
const props = (isWorking = false): RenderPropsOf['AbovePrompt'] => {
  const band = {
    hasSurvey: false,
    isCollapsed: false,
    isWorking,
    maxRows: 30,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 29 },
    view: {},
  }
  return band
}

const NOW = Date.parse('2026-10-06T10:00:00Z')
const DOC = 'Z:/repo/.claude/handoff/2026-10-06-1000-abcdef12.md'
// A compaction leaves at least one message: the summary.
const SUMMARY = [{ role: 'user' as const, text: 'Summary of the conversation so far.', toolUses: [] }]

// Stands in for the engine's own (empty) band.
const engineBand = (on: On) =>
  on('ui.render', ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

// Answers what the band reads beneath it; records the slash commands it ran,
// the prompts it submitted, the files it wrote and the compactions that ran.
const answer = (on: On, percent: number) => {
  const seen = {
    runs: [] as string[],
    prompts: [] as string[],
    writes: [] as string[],
    compactions: [] as string[],
    toasts: [] as string[],
    // Files the model wrote with its own tools.
    docs: [] as string[],
    // Commands the session refuses.
    refused: [] as string[],
    // The read-back prompt fails once: the chain dies with the old session.
    failReadBack: false,
    // The fill the session reports; a test moves it.
    percent,
    // The rate-limit windows the session reports; none off a subscription.
    limits: [] as SessionUsage['rateLimits'],
    // The plugin's store, which outlives a session and is shared by every session.
    store: new Map<string, unknown>(),
  }
  on('session.usage', () => ({ value: usage(seen.percent, seen.limits) }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  const { store } = seen
  on('store.get', (_$, e) => ({ value: store.get(e.key) }))
  on('store.set', (_$, e) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', (_$, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('command.run', async ($, e) => {
    if (seen.refused.includes(e.command)) throw new Error('busy')
    seen.runs.push(`/${e.command} ${e.args}`)
    // A real `/clear` starts a new session whose atoms read as never written.
    // The test engine has no `state` noun, so that loss is not simulated here;
    // the read-back test below covers the chain dying with the old session.
    return { text: '' }
  })
  on('clock.now', () => ({ value: NOW }))
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('clock.after', () => ({ value: undefined }))
  on('session.root', () => ({ value: 'Z:\\repo' }))
  on('session.id', () => ({ value: 'abcdef1234567890' }))
  on('fs.write', (_$, e) => {
    seen.writes.push(e.path)
    return { value: undefined }
  })
  on('fs.stat', (_$, e) => {
    if (!seen.docs.includes(e.path.replace(/\\/g, '/'))) throw new Error('ENOENT')
    return { value: { kind: 'file', size: 900, mtimeMs: NOW, isLink: false } }
  })
  on('prompt.submit', (_$, e) => {
    if (seen.failReadBack && e.text.includes('Read the handoff doc')) {
      seen.failReadBack = false
      throw new Error('session gone')
    }
    seen.prompts.push(e.text)
    return { text: e.text, context: e.context }
  })
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('session.compact', (_$, e) => {
    seen.compactions.push(e.trigger)
    return { messages: SUMMARY }
  })
  engineBand(on)
  return seen
}

// A prompt the person sends from the Desktop app.
const typed = ($: Engine, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'sdk' } })

// A main-loop turn ending.
const turnEnds = ($: Engine, reason: 'answer' | 'aborted' | 'error' = 'answer') =>
  $.turn.complete({ turnId: 't', answer: 'ok', durationMs: 1, isAborted: reason === 'aborted', reason })

// Lets the steps the hooks leave running (not awaited) finish.
// The kit's types leave out timers, but the test runtime has them.
const tick = (globalThis as unknown as { setTimeout: (fn: () => void, ms: number) => unknown }).setTimeout
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise<void>(resolve => tick(resolve, 0))
}

const BAND = { plugin: 'context-meter', component: 'AbovePrompt' } as const

test('desktop draws a thin strip and one zone line, the terminal a text row with the same figures', async ($, on) => {
  answer(on, 60)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })

  const desk = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  // One image: the context bar.
  const bars = await desk.findAll({ type: 'Svg' })
  expect(bars.length).toBe(1)
  const card = bars[0]
  expect(card?.props.alt).toBe('Context 60% full, 120k of 200k tokens')
  // An image, not a frame: a frame takes a default height far taller than the strip.
  expect(card?.props.isInteractive).toBeUndefined()
  // 120k: past the 100k dumb-zone mark. The zone is a text line.
  expect(await desk.find({ type: 'Text', text: /Dumb zone/ })).toBeDefined()
  expect(await desk.find({ key: 'handoff' })).toBeDefined()
  await desk.unmount()

  const term = await $.ui.mount({ ...BAND, surface: 'terminal', props: props() })
  expect(await term.find({ type: 'Svg' })).toBeUndefined()
  expect(await term.find({ type: 'Text', text: /^60%$/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /^dumb zone$/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /120k\/200k/ })).toBeDefined()
  await term.unmount()
})

test('each rate limit shows its percent, with its reset where the band has room', async ($, on) => {
  const seen = answer(on, 20)
  seen.limits = [
    { kind: 'five_hour', percentUsed: 41.6, resetsAt: '2026-10-06T12:10:00Z' },
    { kind: 'seven_day', percentUsed: 92 },
  ]
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })

  const desk = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  expect(await desk.find({ type: 'Text', text: /^5h 42% · resets in 2h 10m$/ })).toBeDefined()
  expect(await desk.find({ type: 'Text', text: /^7d 92%$/ })).toBeDefined()
  // Close to the cap: the figure takes the error color, and stays text.
  expect((await desk.find({ type: 'Text', text: /^92%$/ }))?.props.color).toBe('error')
  expect((await desk.find({ type: 'Text', text: /^42%$/ }))?.props.color).toBeUndefined()
  await desk.unmount()

  const term = await $.ui.mount({ ...BAND, surface: 'terminal', props: props() })
  expect(await term.find({ type: 'Text', text: /40k\/200k.* · 5h 42% · 7d 92%$/ })).toBeDefined()
  await term.unmount()
})

test('a limit that moves between tool calls redraws on the measurement', async ($, on) => {
  const seen = answer(on, 20)
  seen.limits = [{ kind: 'five_hour', percentUsed: 10 }]
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: props() })
  expect(await ui.find({ type: 'Text', text: / · 5h 10%$/ })).toBeDefined()
  seen.limits = [{ kind: 'five_hour', percentUsed: 11 }]
  await $.session.measure({ ...usage(20, seen.limits), changed: ['rateLimits'] })
  await settle()
  expect(await ui.find({ type: 'Text', text: / · 5h 11%$/ })).toBeDefined()
  await ui.unmount()
})

test('off a subscription the band shows no limits', async ($, on) => {
  answer(on, 20)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const desk = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  expect(await desk.find({ type: 'Text', text: /5h|7d/ })).toBeUndefined()
  await desk.unmount()
})

test('the zones follow tokens: 70k on a 200k window is already fading', async ($, on) => {
  answer(on, 35)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const term = await $.ui.mount({ ...BAND, surface: 'terminal', props: props() })
  expect(await term.find({ type: 'Text', text: /^quality fading$/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /70k\/200k/ })).toBeDefined()
  await term.unmount()
})

test('Handoff: Claude writes the doc, the context is cleared, then Claude reads the doc back', async ($, on) => {
  const seen = answer(on, 60)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })

  await ui.press({ key: 'handoff' })
  await settle()
  expect(seen.prompts[0]).toContain(`write a handoff doc to ${DOC}`)
  expect(seen.writes.map(p => p.replace(/\\/g, '/'))).toContain('Z:/repo/.claude/handoff/.gitignore')
  expect(seen.runs).toEqual([])

  // Claude's turn: it writes the doc.
  seen.docs.push(DOC)
  await turnEnds($)
  await settle()
  expect(seen.runs).toEqual(['/clear '])
  expect(seen.prompts[1]).toContain(`just cleared for a handoff. Read the handoff doc at ${DOC}`)
  // The new session's state was empty; the chain refilled it.
  expect(await ui.find({ type: 'Text', text: /handoff 3\/3/ })).toBeDefined()

  // The read-back turn ends the handoff.
  seen.percent = 10
  await turnEnds($)
  await settle()
  expect(await ui.find({ type: 'Text', text: /handoff \d\/3/ })).toBeUndefined()

  // Back past the mark minutes after the clear: a toast about the baseline, no new handoff.
  seen.percent = 60
  await turnEnds($)
  await settle()
  expect(seen.toasts.some(t => t.includes('baseline is too large'))).toBe(true)
  expect(seen.prompts.length).toBe(2)
  expect(seen.runs).toEqual(['/clear '])
  expect(await ui.find({ key: 'handoff' })).toBeDefined()
  await ui.unmount()
})

test('a read-back the old session could not send rides on the first prompt of the new one', async ($, on) => {
  const seen = answer(on, 60)
  seen.failReadBack = true
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  await ui.press({ key: 'handoff' })
  seen.docs.push(DOC)
  await turnEnds($)
  await settle()
  expect(seen.runs).toEqual(['/clear '])
  expect(seen.prompts.length).toBe(1)
  expect(seen.toasts.some(t => t.startsWith('The read-back did not start'))).toBe(true)

  const first = await typed($, 'where were we?')
  expect(first.drop).toBeUndefined()
  expect((first.context ?? []).join('\n')).toContain(`Read the handoff doc at ${DOC}`)
  // Once only.
  const again = await typed($, 'and now?')
  expect((again.context ?? []).join('\n')).not.toContain('Read the handoff doc')
  await ui.unmount()
})

test('a handoff leaves nothing in the shared store, so no other chat can see it', async ($, on) => {
  const seen = answer(on, 60)
  seen.failReadBack = true
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  await ui.press({ key: 'handoff' })
  seen.docs.push(DOC)
  await turnEnds($)
  await settle()
  expect(seen.runs).toEqual(['/clear '])
  // The store is one file for every open chat of every project: even with a
  // read-back still owed, the job stays in this chat's own process.
  expect([...seen.store.keys()]).toEqual([])
  await ui.unmount()
})

test('a prompt typed while the doc is written tells Claude to add to the doc', async ($, on) => {
  const seen = answer(on, 60)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  await ui.press({ key: 'handoff' })
  await settle()
  const mid = await typed($, 'one more thing')
  expect((mid.context ?? []).join('\n')).toContain(`append a short note on this exchange to that doc`)
  expect(seen.prompts.at(-1)).toBe('one more thing')
  await ui.unmount()
})

test('a doc turn the user stopped keeps the context', async ($, on) => {
  const seen = answer(on, 60)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  await ui.press({ key: 'handoff' })
  seen.docs.push(DOC)
  await turnEnds($, 'aborted')
  await settle()
  expect(seen.runs).toEqual([])
  expect(seen.toasts.some(t => t.startsWith('The handoff stopped with the turn'))).toBe(true)
  expect(await ui.find({ key: 'handoff' })).toBeDefined()
  await ui.unmount()
})

test('where /clear is refused, the handoff compacts with the doc named', async ($, on) => {
  const seen = answer(on, 60)
  seen.refused.push('clear')
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  await ui.press({ key: 'handoff' })
  seen.docs.push(DOC)
  await turnEnds($)
  await settle()
  expect(seen.runs.length).toBe(1)
  expect(seen.runs[0]).toContain(`/compact A handoff doc for this session is at ${DOC}`)
  expect(seen.prompts[1]).toContain('just compacted for a handoff')
  await ui.unmount()
})

test('where /clear and /compact are both refused, a toast says so and the context is kept', async ($, on) => {
  const seen = answer(on, 60)
  seen.refused.push('clear', 'compact')
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  await ui.press({ key: 'handoff' })
  seen.docs.push(DOC)
  await turnEnds($)
  await settle()
  expect(seen.runs).toEqual([])
  expect(seen.toasts.some(t => t.startsWith('/compact did not run'))).toBe(true)
  // No read-back, now or on the next prompt.
  expect(seen.prompts.length).toBe(1)
  expect(((await typed($, 'and now?')).context ?? []).join('\n')).not.toContain('Read the handoff doc')
  expect(await ui.find({ key: 'handoff' })).toBeDefined()
  await ui.unmount()
})

test('without a doc after two turns, nothing compacts and a toast says so', async ($, on) => {
  const seen = answer(on, 60)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  await ui.press({ key: 'handoff' })
  await turnEnds($)
  await turnEnds($)
  await settle()
  expect(seen.runs).toEqual([])
  expect(seen.toasts.some(t => t.startsWith('No handoff doc at'))).toBe(true)
  await ui.unmount()
})

test("the engine's own compaction runs untouched, and the band shows the drop at once", async ($, on) => {
  const seen = answer(on, 60)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: props() })
  expect(await ui.find({ type: 'Text', text: /^60%$/ })).toBeDefined()
  seen.percent = 10
  const ran = await $.session.compact({ trigger: 'auto', messages: SUMMARY })
  await settle()
  expect(ran.skip).toBeUndefined()
  expect(seen.compactions).toEqual(['auto'])
  // No turn ended, yet the band already reads the new fill.
  expect(await ui.find({ type: 'Text', text: /^10%$/ })).toBeDefined()
  // A compaction starts no handoff.
  expect(seen.prompts).toEqual([])
  expect(seen.runs).toEqual([])
  await ui.unmount()
})

test('a window of 0 draws nothing', async ($, on) => {
  on('session.usage', () => ({ value: { ...usage(0), context: { tokens: 0, window: 0, percent: 0 } } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  engineBand(on)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  await ui.unmount()
})

test('entering the dumb zone warns once and offers the button; the handoff never starts by itself', async ($, on) => {
  const seen = answer(on, 60)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const warnings = () => seen.toasts.filter(t => t.includes('Press Handoff (or type /handoff)')).length
  expect(warnings()).toBe(1)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  // A solid button now, not the quiet one.
  expect((await ui.find({ key: 'handoff' }))?.props.plain).toBeUndefined()
  await ui.unmount()
  await turnEnds($)
  await turnEnds($)
  await settle()
  // One toast per mark, however many turns end past it.
  expect(warnings()).toBe(1)
  expect(seen.prompts).toEqual([])
  expect(seen.runs).toEqual([])
})

test('before the dumb zone the Handoff button is quiet; while a turn runs there is none', async ($, on) => {
  answer(on, 45)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const idle = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  expect((await idle.find({ key: 'handoff' }))?.props.plain).toBe(true)
  await idle.unmount()
  const busy = await $.ui.mount({ ...BAND, surface: 'desktop', props: props(true) })
  expect(await busy.find({ key: 'handoff' })).toBeUndefined()
  await busy.unmount()
})

test('/handoff runs the same steps as the button, at any fill', async ($, on) => {
  const seen = answer(on, 20)
  await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true })
  const first = await $.command.run({ command: 'handoff', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  expect(first.text).toContain('Claude writes the state doc')
  await settle()
  expect(seen.toasts).toEqual([])
  expect(seen.prompts[0]).toContain('write a handoff doc')
  const again = await $.command.run({ command: 'handoff', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  expect(again.text).toContain('already running')
  expect(seen.prompts.length).toBe(1)
})

test('the band draws nothing before the first reading', async ($, on) => {
  engineBand(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: props() })
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  expect(await ui.find({ key: 'handoff' })).toBeUndefined()
  await ui.unmount()
})
