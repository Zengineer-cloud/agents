import type { On } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import { LOOKS_DESTRUCTIVE, changed, cleaned, deleted, discarded, dropped, locate, question, refusal, resolve, risks, untracked, wholeRepos } from '../hooks/loss'

const first = (command: string) => risks(command)[0]

describe('risks: git', () => {
  test('reset --hard discards every tracked change, a soft reset none', () => {
    expect(first('git reset --hard HEAD~1')).toEqual({ kind: 'discard', label: 'git reset --hard HEAD~1', dir: undefined, paths: [], staged: true })
    expect(risks('git reset --soft HEAD~1 && git reset HEAD file.ts')).toEqual([])
  })
  test('checkout and restore name the paths they overwrite', () => {
    expect(first('git checkout -- src/a.ts')).toMatchObject({ kind: 'discard', paths: ['src/a.ts'], staged: false })
    expect(first('git checkout .')).toMatchObject({ paths: ['.'], staged: false })
    expect(first('git checkout main -- src')).toMatchObject({ paths: ['src'], staged: true })
    expect(first('git restore --source HEAD~2 src/a.ts')).toMatchObject({ paths: ['src/a.ts'], staged: false })
    expect(first('git restore --staged --worktree .')).toMatchObject({ paths: ['.'], staged: true })
  })
  test('a forced checkout or switch discards every tracked change', () => {
    expect(first('git checkout -f main')).toMatchObject({ kind: 'discard', paths: [], staged: true })
    expect(first('git switch --discard-changes main')).toMatchObject({ kind: 'discard', paths: [], staged: true })
  })
  test('unstaging and a plain switch lose nothing', () => {
    expect(risks('git restore --staged . && git switch main && git checkout -b feature')).toEqual([
      // a branch name is measured as a path and matches no changed file
      { kind: 'discard', label: 'git checkout -b feature', dir: undefined, paths: ['feature'], staged: false },
    ])
  })
  test('clean keeps its flags for the dry run, and a dry run is not a risk', () => {
    expect(first('git clean -fdx build')).toEqual({ kind: 'clean', label: 'git clean -fdx build', dir: undefined, args: ['-fdx', 'build'] })
    expect(risks('git clean -nfd; git clean --dry-run -f')).toEqual([])
  })
  test('clean drops flags that would undo the dry run or wait for input', () => {
    expect(first('git clean -f -i --no-dry-run')).toMatchObject({ args: ['-f'] })
  })
  test('a forced push names the remote branch it rewrites', () => {
    expect(first('git push --force')).toMatchObject({ kind: 'push', refs: [{ src: 'HEAD' }] })
    expect(first('git push -fu origin feat/x')).toMatchObject({ refs: [{ src: 'feat/x', ref: 'origin/feat/x' }] })
    expect(first('git push --force-with-lease origin HEAD:refs/heads/main')).toMatchObject({ refs: [{ src: 'HEAD', ref: 'origin/main' }] })
    expect(first('git push origin +dev:main')).toMatchObject({ refs: [{ src: 'dev', ref: 'origin/main' }] })
    expect(risks('git push origin main && git push -u origin feat/x')).toEqual([])
  })
  test('a refspec that would read as a git option is not measured', () => {
    expect(first('git push -f origin +--output=x:main')).toMatchObject({ kind: 'push', refs: [] })
  })
  test('reads the folder from a leading cd and from git -C', () => {
    expect(first('cd /z/github_projects/agents && git reset --hard')?.dir).toBe('/z/github_projects/agents')
    expect(first('git -C web -c core.pager=cat reset --hard')?.dir).toBe('web')
    expect(first('cd /z/github_projects && git -C agents clean -fd')?.dir).toBe('Z:/github_projects/agents')
  })
})

describe('risks: deletes', () => {
  test('finds recursive deletes in both shells', () => {
    expect(first('rm -rf build dist')).toEqual({ kind: 'delete', label: 'rm -rf build dist', dir: undefined, targets: ['build', 'dist'] })
    expect(first('Remove-Item -Recurse -Force .\\out')).toMatchObject({ targets: ['.\\out'] })
    expect(first("Remove-Item -Path 'a','b' -rec")).toMatchObject({ targets: ['a', 'b'] })
    expect(first('rd /s /q build')).toMatchObject({ targets: ['build'] })
    expect(first('cd web && rm -fR node_modules 2>/dev/null')).toMatchObject({ dir: 'web', targets: ['node_modules'] })
  })
  test('a delete that is not recursive is not a risk', () => {
    expect(risks('rm notes.txt; Remove-Item -Force notes.txt; rmdir empty')).toEqual([])
  })
  test('a target the command text cannot name is left out', () => {
    expect(risks('rm -rf "$TMP/x" ~/old; Remove-Item -Recurse $env:TEMP\\x')).toEqual([])
  })
  test('text inside a heredoc or another tool is not a delete', () => {
    expect(risks("cat > notes.md <<'EOF'\nrm -rf build\nEOF")).toEqual([])
    expect(risks('echo "rm -rf build" && grep -r "git reset --hard" docs')).toEqual([])
  })
})

describe('LOOKS_DESTRUCTIVE', () => {
  test('matches what risks() finds', () => {
    for (const command of ['git reset --hard', 'git clean -fd', 'git push -f origin x', 'git push origin +a:b', 'git checkout .', 'rm -rf build', 'Remove-Item x -Recurse', 'rd /s /q x']) {
      expect(LOOKS_DESTRUCTIVE.test(command)).toBe(true)
    }
  })
  test('lets ordinary commands through', () => {
    for (const command of ['git status', 'git push origin main', 'git commit -m "reset the form"', 'rm notes.txt', 'npm run clean']) {
      expect(LOOKS_DESTRUCTIVE.test(command)).toBe(false)
    }
  })
})

describe('paths', () => {
  test('resolve works out dots and both path styles', () => {
    expect(resolve('Z:/repo', './build/')).toBe('Z:/repo/build')
    expect(resolve('Z:\\repo\\web', '..\\dist')).toBe('Z:/repo/dist')
    expect(resolve('Z:/repo', '/z/other/x')).toBe('Z:/other/x')
    expect(resolve('Z:/repo', '.')).toBe('Z:/repo')
    expect(resolve('Z:/repo', '/tmp/x')).toBe('/tmp/x')
  })
  test('locate gives the folder to run git in and the pathspec', () => {
    expect(locate('Z:/repo/build')).toEqual({ cwd: 'Z:/repo', spec: 'build' })
    expect(locate('Z:/repo/build/*')).toEqual({ cwd: 'Z:/repo/build', spec: '*' })
    expect(locate('Z:/repo/src/*.tmp')).toEqual({ cwd: 'Z:/repo/src', spec: '*.tmp' })
  })
})

describe("git's answers", () => {
  const STATUS = ' M src/a.ts\nM  src/staged.ts\nMM src/both.ts\nR  old.ts -> new.ts\n?? scratch/\n!! node_modules/\n'
  test('changed reads the working copy, or the index too', () => {
    expect(changed(STATUS, false)).toEqual(['src/a.ts', 'src/both.ts'])
    expect(changed(STATUS, true)).toEqual(['src/a.ts', 'src/staged.ts', 'src/both.ts', 'new.ts'])
    expect(untracked(STATUS)).toEqual(['scratch/'])
  })
  test('a clean tree is no loss', () => {
    expect(discarded('git reset --hard', '', true)).toEqual([])
    expect(cleaned('git clean -fd', '')).toEqual([])
    expect(dropped('git push -f', 'origin/main', '')).toEqual([])
    expect(deleted('rm -rf build', ['', '!! build/\n'])).toEqual([])
    expect(wholeRepos('rm -rf x', [])).toEqual([])
  })
  test('each loss says what goes and counts it', () => {
    expect(discarded('git reset --hard', STATUS, true)[0].effect).toBe('discard uncommitted changes in 4 files')
    expect(cleaned('git clean -fd', 'Would remove notes.md\r\nWould remove scratch/\nWould skip repository vendor/x\n')[0]).toEqual({
      label: 'git clean -fd',
      effect: 'delete 2 untracked paths',
      items: ['notes.md', 'scratch/'],
    })
    expect(dropped('git push -f', 'origin/main', 'abc1234 fix the form\n')[0].effect).toBe('drop 1 commit from origin/main (as of the last fetch)')
    expect(deleted('rm -rf src', [STATUS])[0].items).toContain('scratch/ (untracked)')
    expect(deleted('rm -rf src', [STATUS])[0].items).toContain('src/a.ts (uncommitted changes)')
    expect(wholeRepos('rm -rf agents', ['Z:/github_projects/agents'])[0].effect).toContain('1 whole repository')
  })
})

describe('question and refusal', () => {
  const many = { label: 'git clean -fd', effect: 'delete 12 untracked paths', items: Array.from({ length: 12 }, (_, i) => `f${i}.txt`) }
  test('the question lists ten items and counts the rest', () => {
    const text = question([many])
    expect(text).toContain('"git clean -fd" would delete 12 untracked paths:')
    expect(text).toContain('• f9.txt')
    expect(text).not.toContain('• f10.txt')
    expect(text).toContain('• and 2 more')
    expect(text.endsWith('Run it?')).toBe(true)
  })
  test('a plain refusal tells Claude not to find another way', () => {
    expect(refusal([many], '')).toContain('Do not get the same result another way')
    expect(refusal([many], '')).toContain('f0.txt, f1.txt, f2.txt, f3.txt, f4.txt, ...')
  })
  test('typed text is passed on as the answer to follow', () => {
    expect(refusal([many], 'stash first')).toContain('They answered: "stash first". Follow that answer.')
  })
})

// A repo at Z:/r whose `git status` answers what the test gives it, and a user
// who picks `answer` in the question dialog.
function repo(on: On, status: string, answer?: string) {
  const state = { ran: [] as string[], gitRuns: [] as string[], asked: [] as string[] }
  const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('session.cwd', () => ({ value: 'Z:/r' }))
  on('fs.exists', () => ({ value: false }))
  on('ui.status', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    state.gitRuns.push(`${e.argv.join(' ')} @ ${e.init?.cwd}`)
    return out(e.argv[1] === 'status' ? status : 'Z:/r\nmain\n')
  })
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const asked = e.questions[0].question
    state.asked.push(asked)
    return answer === undefined ? { deny: 'dismissed' } : { result: { questions: e.questions, answers: { [asked]: answer } } }
  })
  on('tool.call', { tool: 'PowerShell' }, (_, e) => {
    state.ran.push(e.command)
    return { result: { stdout: '', stderr: '', interrupted: false } }
  })
  return state
}

test('a reset that would discard changes asks first, and a refusal stops it', async ($, on) => {
  const state = repo(on, ' M src/a.ts\n', "Don't run")
  const r = await $.tool.call({ tool: 'PowerShell', command: 'Set-Location web; git reset --hard' })
  expect(state.asked[0]).toContain('"git reset --hard" would discard uncommitted changes in 1 file:\n• src/a.ts')
  expect(state.ran).toEqual([])
  expect(JSON.stringify(r)).toContain('guard: the user did not approve this command')
  expect(state.gitRuns).toContain('git status --porcelain --untracked-files=no @ Z:/r/web') // in the folder the command names
})

test('the command runs after the user picks Run it', async ($, on) => {
  const state = repo(on, ' M src/a.ts\n', 'Run it')
  await $.tool.call({ tool: 'PowerShell', command: 'git reset --hard' })
  expect(state.asked.length).toBe(1)
  expect(state.ran).toEqual(['git reset --hard'])
})

test('a dismissed question is a refusal', async ($, on) => {
  const state = repo(on, ' M src/a.ts\n')
  await $.tool.call({ tool: 'PowerShell', command: 'git reset --hard' })
  expect(state.ran).toEqual([])
})

test('nothing to lose, no question', async ($, on) => {
  const state = repo(on, '', "Don't run")
  await $.tool.call({ tool: 'PowerShell', command: 'git reset --hard; Remove-Item -Recurse -Force dist' })
  expect(state.asked).toEqual([])
  expect(state.ran).toEqual(['git reset --hard; Remove-Item -Recurse -Force dist'])
  expect(state.gitRuns).toContain('git status --porcelain -- dist @ Z:/r')
})
