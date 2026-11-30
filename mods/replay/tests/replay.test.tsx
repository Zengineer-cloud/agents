import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// Not annotated: `isCollapsed` is required from Claude Code 2.1.3xx and unknown
// before it, and a plain value type-checks against both.
const bandProps = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 30, bodyColumns: 120, scroll: { offset: 0, bodyRows: 29 }, view: {} }
const BAND = { plugin: 'replay', component: 'AbovePrompt', surface: 'desktop', props: bandProps } as const
const PANE = {
  plugin: 'replay',
  component: 'Pane',
  requestId: 'replay',
  surface: 'desktop',
  props: { title: 'Replay', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

// Stands for the engine: a session in Z:/r with the given files, where every
// tool call answers `answer`, and a surface that places the pane or not.
function engine(on: On, files: Record<string, string>, options: { isPlaced?: boolean; deny?: string } = {}) {
  const seen = { opened: 0, closed: 0 }
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.cwd', () => ({ value: 'Z:/r' }))
  on('fs.read', (_$, e) => {
    const text = files[e.path.replace(/\\/g, '/')]
    if (text === undefined) throw new Error('no such file')
    return { value: text }
  })
  on('tool.call', () => (options.deny ? { deny: options.deny } : { result: {} }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('ui.open', () => {
    seen.opened++
    return { value: options.isPlaced === false ? { isPlaced: false, reason: 'narrow' } : { isPlaced: true } }
  })
  on('ui.close', () => {
    seen.closed++
    return { value: undefined }
  })
  on('ui.render', (eng, e) => {
    const { Box } = eng.ui.resolve(e)
    return <Box />
  })
  return seen
}

// One main-loop turn that makes the given tool calls.
async function turn($: Engine, calls: () => Promise<unknown>) {
  await $.turn.start({ text: 'go', turnId: 't' })
  await calls()
  await $.turn.complete({ turnId: 't', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
}

const twoEdits = ($: Engine) => async () => {
  await $.tool.call({ tool: 'Edit', file_path: 'Z:\\r\\src\\a.ts', old_string: 'two', new_string: 'TWO' })
  await $.tool.call({ tool: 'Write', file_path: 'Z:/r/notes.md', content: 'hello\n' })
}

test('a turn with edits leaves a hint above the prompt until the next turn starts', async ($, on) => {
  engine(on, { 'Z:/r/src/a.ts': 'one\ntwo\nthree\n' })
  await turn($, twoEdits($))

  const band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Text', text: /edits/ }))?.text).toBe('2 edits in the last turn')
  expect(await band.find({ key: 'replay' })).toBeDefined()
  await band.unmount()

  await $.turn.start({ text: 'thanks', turnId: 't2' })
  const later = await $.ui.mount(BAND)
  expect(await later.find({ key: 'replay' })).toBeUndefined()
  await later.unmount()
})

test('the pane steps through the edits, each with its diff', async ($, on) => {
  const seen = engine(on, { 'Z:/r/src/a.ts': 'one\ntwo\nthree\n' })
  await turn($, twoEdits($))

  const band = await $.ui.mount(BAND)
  await band.press({ key: 'replay' })
  await band.unmount()
  expect(seen.opened).toBe(1)

  const pane = await $.ui.mount(PANE)
  expect((await pane.find({ type: 'Text', text: /^Step/ }))?.text).toBe('Step 1 of 2 · src/a.ts')
  // The Edit is drawn against the whole file, so the hunk has its real line number.
  expect((await pane.find({ type: 'Code' }))?.props).toMatchObject({ format: 'diff', source: '@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three' })

  await pane.press({ key: 'next' })
  expect((await pane.find({ type: 'Text', text: /^Step/ }))?.text).toBe('Step 2 of 2 · notes.md')
  expect((await pane.find({ type: 'Text', text: /^Write/ }))?.text).toBe('Write, new file · +1 -0')
  await pane.press({ key: 'next' }) // already on the last step
  expect((await pane.find({ type: 'Text', text: /^Step/ }))?.text).toBe('Step 2 of 2 · notes.md')

  await pane.press({ key: 'close' })
  expect(seen.closed).toBe(1)
  await pane.unmount()
})

test('an edit that was denied is not a step', async ($, on) => {
  engine(on, { 'Z:/r/src/a.ts': 'one\ntwo\nthree\n' }, { deny: 'not allowed' })
  await turn($, twoEdits($))

  const band = await $.ui.mount(BAND)
  expect(await band.find({ key: 'replay' })).toBeUndefined()
  await band.unmount()
})

test('a turn with no edits keeps the last replay but shows no hint', async ($, on) => {
  engine(on, {})
  await turn($, async () => {
    await $.tool.call({ tool: 'Write', file_path: 'Z:/r/notes.md', content: 'hello\n' })
  })
  await turn($, async () => {})

  const band = await $.ui.mount(BAND)
  expect(await band.find({ key: 'replay' })).toBeUndefined()
  await band.unmount()

  const pane = await $.ui.mount(PANE)
  expect((await pane.find({ type: 'Text', text: /^Step/ }))?.text).toBe('Step 1 of 1 · notes.md')
  await pane.unmount()
})

test('where no surface places the pane, the band draws the step', async ($, on) => {
  engine(on, {}, { isPlaced: false })
  await turn($, async () => {
    await $.tool.call({ tool: 'Write', file_path: 'Z:/r/notes.md', content: 'hello\n' })
  })

  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await band.press({ key: 'replay' })
  expect((await band.find({ type: 'Text', text: /^Step/ }))?.text).toBe('Step 1 of 1 · notes.md')
  expect((await band.find({ type: 'Code' }))?.props).toMatchObject({ language: 'diff', source: '@@ -0,0 +1,1 @@\n+hello' })

  await band.press({ key: 'close' })
  expect(await band.find({ type: 'Text', text: /^Step/ })).toBeUndefined()
  await band.unmount()
})
