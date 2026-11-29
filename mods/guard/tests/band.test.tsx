import { expect, test } from 'claude-code/testing'

// Not annotated: `isCollapsed` is required from Claude Code 2.1.3xx and unknown
// before it, and a plain value type-checks against both.
const props = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 30,
  bodyColumns: 120,
  scroll: { offset: 0, bodyRows: 29 },
  view: {},
}
const BAND = { plugin: 'guard', component: 'AbovePrompt' } as const

test('the Desktop Code tab gets the status line as a band row; the terminal keeps its status line', async ($, on) => {
  const statuses: string[] = []
  on('session.start', (_eng, e) => ({ cwd: e.cwd }))
  on('command.register', (_eng, e) => ({ value: { command: e.name } }))
  on('fs.exists', (_eng, e) => ({ value: e.path.replace(/\\/g, '/') === 'Z:/r/pnpm-lock.yaml' }))
  on('ui.status', (_eng, e) => {
    if (e.text) statuses.push(e.text)
    return { value: undefined }
  })
  on('process.run', () => ({
    value: { exitCode: 0, stdout: 'Z:/r\nmain\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('ui.render', (eng, e) => {
    const { Box } = eng.ui.resolve(e)
    return <Box />
  })

  await $.session.start({ cwd: 'Z:/r', surface: 'desktop', isInteractive: true })
  expect(statuses).toEqual(['r · pnpm · main'])

  const desk = await $.ui.mount({ ...BAND, surface: 'desktop', props })
  expect(await desk.find({ type: 'Text', text: /^r · pnpm · main$/ })).toBeDefined()
  await desk.unmount()

  const term = await $.ui.mount({ ...BAND, surface: 'terminal', props })
  expect(await term.find({ type: 'Text', text: /pnpm/ })).toBeUndefined()
  await term.unmount()
})
