import type { On } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import { excerpt, newestSpec, notRepoLine } from '../hooks/rules'

describe('notes', () => {
  test('the parent folder lists its repos and the cd rule', () => {
    const line = notRepoLine('Z:\\github_projects', ['agents', 'zennlogic.com'])
    expect(line).toContain('not a git repo')
    expect(line).toContain('agents, zennlogic.com')
    expect(line).toContain('absolute cd')
  })
  test('picks the newest status file', () => {
    expect(newestSpec([{ path: 'specs/a.md', mtimeMs: 1 }, { path: 'specs/b/status.md', mtimeMs: 5 }])?.path).toBe('specs/b/status.md')
    expect(newestSpec([])).toBeUndefined()
  })
  test('excerpt drops front matter and blank lines and caps the length', () => {
    const text = '---\ntitle: x\n---\n\n# Status\n\n' + Array.from({ length: 20 }, (_, i) => `- item ${i}`).join('\n')
    const out = excerpt(text, 3)
    expect(out).toBe('# Status\n- item 0\n- item 1\n...')
  })
})

const norm = (p: string) => p.replace(/\\/g, '/')
const entry = (name: string, kind: 'dir' | 'file', mtimeMs = 0) => ({ name, kind, size: 0, mtimeMs, isLink: false })
const ran = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

// A repo at Z:/r on main, pnpm in web/, with two spec notes; the newer is b.
function repo(on: On, gitRuns: string[] = []) {
  on('session.cwd', () => ({ value: 'Z:/r' }))
  on('fs.exists', (_, e) => ({ value: norm(e.path) === 'Z:/r/web/pnpm-lock.yaml' }))
  on('fs.list', (_, e) => {
    if (norm(e.path) === 'Z:/r') return { value: ['specs', 'web'].map(n => entry(n, 'dir')) }
    if (norm(e.path) === 'Z:/r/specs') return { value: [entry('a.md', 'file', 1), entry('b', 'dir')] }
    return { value: [] }
  })
  on('fs.stat', (_, e) => {
    if (norm(e.path) !== 'Z:/r/specs/b/status.md') throw new Error('no such file')
    return { value: entry('status.md', 'file', 5) }
  })
  on('fs.read', (_, e) => ({ value: norm(e.path) === 'Z:/r/specs/b/status.md' ? '# b\n- built, not reviewed' : '# a' }))
  on('process.run', (_, e) => {
    gitRuns.push(e.argv.join(' '))
    return ran('Z:/r\nmain\n')
  })
}

const where = { command: 'where', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } } as const
const typed = { text: 'hello', wait: false, origin: { kind: 'composer' } } as const

test('/where shows the repo, package manager, branch and the newest spec note', async ($, on) => {
  const gitRuns: string[] = []
  repo(on, gitRuns)
  const { text } = await $.command.run(where)
  expect(text).toBe('r · pnpm in web/ · main\n\nLatest spec, specs/b/status.md:\n# b\n- built, not reviewed')
  expect(gitRuns).toEqual(['git rev-parse --show-toplevel --abbrev-ref HEAD']) // no git status, no git log
})

test('the first typed prompt carries the newest spec note, and no later one does', async ($, on) => {
  repo(on)
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  const first = await $.prompt.submit(typed)
  expect(first.context).toEqual(['session-context:\nLatest spec, specs/b/status.md:\n# b\n- built, not reviewed'])
  const second = await $.prompt.submit(typed)
  expect(second.context ?? []).toEqual([])
})

test('outside a repo, /where names the repos in the folder and the cd rule', async ($, on) => {
  on('session.cwd', () => ({ value: 'Z:/p' }))
  on('process.run', () => ran('', 128))
  on('fs.list', () => ({ value: [entry('agents', 'dir'), entry('notes', 'dir'), entry('.cache', 'dir')] }))
  on('fs.exists', (_, e) => ({ value: norm(e.path) === 'Z:/p/agents/.git' }))
  const { text } = await $.command.run(where)
  expect(text).toContain('Folder Z:/p is not a git repo. It holds 1 repos (agents).')
})
