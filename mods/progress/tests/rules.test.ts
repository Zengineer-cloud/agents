import { describe, expect, test } from 'claude-code/testing'

import type { Agent, Task } from '../types'
import {
  type Info,
  agentLine,
  agentMark,
  boxes,
  census,
  created,
  elapsed,
  factoryLine,
  factoryOf,
  fromTodos,
  hasWork,
  isOpenWork,
  merge,
  newest,
  running,
  stageOf,
  tally,
  taskMark,
  updated,
} from '../hooks/rules'

const three: Task[] = [
  { id: '1', subject: 'Read the code', status: 'completed' },
  { id: '2', subject: 'Write the rules', status: 'in_progress' },
  { id: '3', subject: 'Add tests', status: 'pending' },
]

describe('tasks', () => {
  test('TodoWrite replaces the list', () => {
    expect(fromTodos([{ content: 'a', status: 'completed' }, { content: 'b', status: 'odd' }])).toEqual([
      { id: '1', subject: 'a', status: 'completed' },
      { id: '2', subject: 'b', status: 'pending' },
    ])
  })
  test('TaskCreate adds a pending task, once', () => {
    const one = created([], '7', 'Ship it')
    expect(one).toEqual([{ id: '7', subject: 'Ship it', status: 'pending' }])
    expect(created(one, '7', 'Ship it')).toEqual(one)
  })
  test('TaskUpdate changes one task, and deleted takes it out', () => {
    expect(updated(three, { taskId: '3', status: 'in_progress' })[2].status).toBe('in_progress')
    expect(updated(three, { taskId: '3', subject: 'Add more tests' })[2]).toEqual({ id: '3', subject: 'Add more tests', status: 'pending' })
    expect(updated(three, { taskId: '2', status: 'deleted' }).map(t => t.id)).toEqual(['1', '3'])
    expect(updated(three, { taskId: '9', status: 'completed' })).toEqual(three)
  })
  test('tally counts the done ones and names the current one', () => {
    expect(tally(three)).toEqual({ done: 1, total: 3, current: 'Write the rules' })
    expect(tally(updated(three, { taskId: '2', status: 'completed' })).current).toBe('Add tests')
    expect(tally([])).toEqual({ done: 0, total: 0, current: undefined })
  })
  test('a list with every task done is not open work', () => {
    expect(isOpenWork(three)).toBe(true)
    expect(isOpenWork(three.map(t => ({ ...t, status: 'completed' as const })))).toBe(false)
    expect(isOpenWork([])).toBe(false)
  })
  test('each state has its own mark', () => {
    expect(three.map(t => taskMark(t.status))).toEqual(['✓', '▸', '○'])
  })
})

const info = (over: Partial<Info>): Info => ({
  id: 'a1',
  type: 'factory:verifier',
  description: 'Verify the build',
  label: 'Verify the build',
  status: 'running',
  startTime: 1_000,
  model: 'claude-fable-5-2',
  tokenCount: 62_000,
  contextWindowSize: 200_000,
  ...over,
})

describe('agents', () => {
  test('an agent becomes a row with its name, model and context figures', () => {
    expect(merge([], [info({})], 5_000)).toEqual([
      { id: 'a1', name: 'factory:verifier', model: 'claude-fable-5-2', status: 'running', doing: 'Verify the build', startedAt: 1_000, endedAt: undefined, tokens: 62_000, window: 200_000 },
    ])
  })
  test('its own name wins over its type, and only the first line of its summary is kept', () => {
    const [row] = merge([], [info({ name: 'checker', label: 'Running the tests\n31 pass so far' })], 5_000)
    expect([row.name, row.doing]).toEqual(['checker', 'Running the tests'])
  })
  test('an agent that ends gets its end time once', () => {
    const live = merge([], [info({})], 5_000)
    const ended = merge(live, [info({ status: 'completed' })], 9_000)
    expect(ended[0].endedAt).toBe(9_000)
    expect(merge(ended, [info({ status: 'completed' })], 20_000)[0].endedAt).toBe(9_000)
  })
  test('an agent the engine dropped is kept, as completed', () => {
    const live = merge([], [info({})], 5_000)
    const after = merge(live, [info({ id: 'a2', type: 'Explore' })], 9_000)
    expect(after.map(a => [a.id, a.status, a.endedAt])).toEqual([
      ['a1', 'completed', 9_000],
      ['a2', 'running', undefined],
    ])
  })
  test('the census counts each kind and leaves out an empty one', () => {
    const rows = merge([], [info({}), info({ id: 'a2', status: 'completed' }), info({ id: 'a3', status: 'failed' }), info({ id: 'a4', status: 'idle' })], 5_000)
    expect(running(rows)).toBe(2)
    expect(census(rows)).toBe('2 running · 1 done · 1 failed')
    expect(census(rows.slice(1, 2))).toBe('1 done')
  })
  test('elapsed reads as seconds, minutes or hours', () => {
    expect([elapsed(48_000), elapsed(134_000), elapsed(3_725_000), elapsed(-5)]).toEqual(['48s', '2m14s', '1h02m', '0s'])
  })
  test('the line gives the mark, name, model, state and time', () => {
    const [row] = merge([], [info({})], 5_000)
    expect(agentLine(row, 135_000)).toBe('● factory:verifier · claude-fable-5-2 · running · 2m14s')
    const done: Agent = { ...row, status: 'completed', endedAt: 49_000, model: '' }
    expect(agentLine(done, 999_000)).toBe('✓ factory:verifier · completed · 48s') // the clock stops at the end
    expect([agentMark('failed'), agentMark('killed'), agentMark('waiting')]).toEqual(['✕', '✕', '○'])
  })
})

describe('factory', () => {
  const STATUS = '---\nstage: build\nbranch: feat/x\npr:\n---\n\n# Status: X\n\nThe next stage: review\n'
  const TASKS = '# Tasks: X\n\n- [x] **T-1** Tests\n- [X] **T-2** Change (AC-1)\n- [ ] **T-3** [P] Change (AC-2)\n  - [ ] a nested box\nSee `- [ ]` in the text.\n'
  test('the stage comes from the front matter line', () => {
    expect(stageOf(STATUS)).toBe('build')
    expect(stageOf('# Status\nno stage here')).toBeUndefined()
  })
  test('the checkboxes of tasks.md are counted at the line start', () => {
    expect(boxes(TASKS)).toEqual({ done: 2, total: 4 })
  })
  test('a spec in progress reads as its slug, stage and task count', () => {
    const f = factoryOf('login-form', STATUS, TASKS)
    expect(f).toEqual({ slug: 'login-form', stage: 'build', done: 2, total: 4 })
    expect(factoryLine(f!)).toBe('factory login-form · build · 2 of 4 tasks')
    expect(factoryLine({ slug: 'x', stage: 'grill', done: 0, total: 0 })).toBe('factory x · grill')
  })
  test('a done spec, or a status with no stage, is nothing in progress', () => {
    expect(factoryOf('x', STATUS.replace('build', 'done'), TASKS)).toBeNull()
    expect(factoryOf('x', '', TASKS)).toBeNull()
  })
  test('the newest status file wins', () => {
    expect(newest([{ slug: 'a', mtimeMs: 1 }, { slug: 'b', mtimeMs: 3 }, { slug: 'c', mtimeMs: 2 }])?.slug).toBe('b')
    expect(newest([])).toBeUndefined()
  })
})

describe('the row', () => {
  test('nothing to show, no row', () => {
    expect(hasWork([], [], null)).toBe(false)
    expect(hasWork(three.map(t => ({ ...t, status: 'completed' as const })), merge([], [info({ status: 'completed' })], 1), null)).toBe(false)
  })
  test('an open task, a running agent or a spec in progress each show it', () => {
    expect(hasWork(three, [], null)).toBe(true)
    expect(hasWork([], merge([], [info({})], 1), null)).toBe(true)
    expect(hasWork([], [], { slug: 'x', stage: 'spec', done: 0, total: 0 })).toBe(true)
  })
})
