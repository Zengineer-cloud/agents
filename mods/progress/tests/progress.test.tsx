import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// Not annotated: `isCollapsed` is required from Claude Code 2.1.3xx and unknown
// before it, and a plain value type-checks against both.
const bandProps = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 30, bodyColumns: 120, scroll: { offset: 0, bodyRows: 29 }, view: {} }
const BAND = { plugin: 'progress', component: 'AbovePrompt', surface: 'desktop', props: bandProps } as const
const PANE = {
  plugin: 'progress',
  component: 'Pane',
  requestId: 'progress',
  surface: 'desktop',
  props: { title: 'Progress', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

// The engine hands a test Windows paths with backslashes.
const slashes = (path: string) => path.replace(/\\/g, '/')

const VERIFIER = {
  id: 'a1',
  description: 'Verify the build',
  type: 'factory:verifier',
  status: 'running',
  kind: 'local_agent',
  taskStatus: 'running',
  label: 'Running the tests',
  startTime: 1_000,
  cwd: 'Z:/r',
  model: 'claude-fable-5-2',
  contextWindowSize: 200_000,
  tokenCount: 62_000,
  tokenSamples: [],
} as const

// Stands for the engine: a session in Z:/r with the given spec files and agents.
function engine(on: On, world: { files?: Record<string, string>; agents?: readonly object[]; isPlaced?: boolean } = {}) {
  const files = world.files ?? {}
  const seen = { opened: 0, closed: 0 }
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.cwd', () => ({ value: 'Z:/r' }))
  on('clock.now', () => ({ value: 135_000 }))
  on('agent.list', () => ({ value: (world.agents ?? []) as never }))
  on('fs.list', (_$, e) => {
    const prefix = `${slashes(e.path)}/`
    const names = [...new Set(Object.keys(files).filter(f => f.startsWith(prefix)).map(f => f.slice(prefix.length).split('/')[0]))]
    return { value: names.map(name => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 1, isLink: false })) }
  })
  on('fs.stat', (_$, e) => {
    if (files[slashes(e.path)] === undefined) throw new Error('no such file')
    return { value: { kind: 'file' as const, size: files[slashes(e.path)].length, mtimeMs: 1, isLink: false } }
  })
  // The timer never fires in a test: a period that resolved would ask for the next one at once.
  on('clock.every', () => new Promise<never>(() => {}))
  on('fs.read', (_$, e) => {
    if (files[slashes(e.path)] === undefined) throw new Error('no such file')
    return { value: files[slashes(e.path)] }
  })
  on('tool.call', { tool: 'TaskCreate' }, (_$, e) => ({ result: { task: { id: `t${e.subject.length}`, subject: e.subject } } }))
  on('tool.call', () => ({ result: {} as never }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('ui.open', () => {
    seen.opened++
    return { value: world.isPlaced === false ? { isPlaced: false, reason: 'narrow' } : { isPlaced: true } }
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

const start = ($: Engine) => $.session.start({ cwd: 'Z:/r', surface: 'desktop', isInteractive: true })
const turnEnds = ($: Engine) => $.turn.complete({ turnId: 't', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
const texts = async (ui: { findAll: (q: { type: string }) => Promise<{ text: string }[]> }) => (await ui.findAll({ type: 'Text' })).map(t => t.text)

test('with nothing in progress there is no row', async ($, on) => {
  engine(on)
  await start($)
  const band = await $.ui.mount(BAND)
  expect(await band.find({ key: 'progress' })).toBeUndefined()
  await band.unmount()
})

test('the task tools fill the row: the count and the current task', async ($, on) => {
  engine(on)
  await start($)
  await $.tool.call({ tool: 'TodoWrite', todos: [
    { content: 'Read the code', status: 'completed', activeForm: 'Reading' },
    { content: 'Write the rules', status: 'in_progress', activeForm: 'Writing' },
    { content: 'Add tests', status: 'pending', activeForm: 'Adding' },
  ] })

  const band = await $.ui.mount(BAND)
  const row = await texts(band)
  expect(row.some(t => t.includes('1 of 3'))).toBe(true)
  expect(row).toContain('Write the rules')
  expect(await band.find({ key: 'progress' })).toBeDefined()
  await band.unmount()
})

test('TaskCreate and TaskUpdate keep the same list, and a subagent\'s calls stay out of it', async ($, on) => {
  engine(on)
  await start($)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Ship', description: 'd' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Review it', description: 'd' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'A subagent task', description: 'd', agentId: 'a1' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 't4', status: 'completed' })

  const pane = await $.ui.mount(PANE)
  const rows = await texts(pane)
  expect(rows).toContain('✓ Ship')
  expect(rows).toContain('○ Review it')
  expect(rows.some(t => t.includes('A subagent task'))).toBe(false)
  await pane.unmount()
})

test('a finished task list goes when the next request starts', async ($, on) => {
  engine(on)
  await start($)
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'Only task', status: 'completed', activeForm: 'x' }] })
  await $.turn.start({ text: 'next', turnId: 't2' })

  const pane = await $.ui.mount(PANE)
  expect(await texts(pane)).toContain('Nothing in progress.')
  await pane.unmount()
})

test('a running agent shows in the row, and the pane gives its model, state, time and context', async ($, on) => {
  const seen = engine(on, { agents: [VERIFIER] })
  await start($)
  await turnEnds($)

  const band = await $.ui.mount(BAND)
  expect(await texts(band)).toContain('agents: 1 running')
  await band.press({ key: 'progress' })
  await band.unmount()
  expect(seen.opened).toBe(1)

  const pane = await $.ui.mount(PANE)
  const rows = await texts(pane)
  expect(rows).toContain('Agents · 1 running')
  expect(rows).toContain('● factory:verifier · claude-fable-5-2 · running · 2m14s')
  expect(rows).toContain('  Running the tests')
  expect(rows.some(t => t.includes('31%'))).toBe(true)
  await pane.press({ key: 'close' })
  expect(seen.closed).toBe(1)
  await pane.unmount()
})

test('a factory spec in progress shows its stage and its task count', async ($, on) => {
  engine(on, {
    files: {
      'Z:/r/specs/login-form/status.md': '---\nstage: build\n---\n',
      'Z:/r/specs/login-form/tasks.md': '- [x] **T-1** Tests\n- [ ] **T-2** Change\n',
    },
  })
  await start($)

  const band = await $.ui.mount(BAND)
  expect(await texts(band)).toContain('factory login-form · build · 1 of 2 tasks')
  await band.unmount()
})

test('where no surface places the pane, the band draws the list', async ($, on) => {
  engine(on, { agents: [VERIFIER], isPlaced: false })
  await start($)
  await turnEnds($)

  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await band.press({ key: 'progress' })
  expect(await texts(band)).toContain('Agents · 1 running')
  await band.press({ key: 'close' })
  expect((await texts(band)).includes('Agents · 1 running')).toBe(false)
  await band.unmount()
})
