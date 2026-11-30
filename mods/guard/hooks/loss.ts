// Pure rules for the loss preview: which commands destroy work, how to read
// git's own answers about what would go, and the question the user gets.
// The register module runs git; nothing here touches `$`.
//
// A command is asked about only when git measures a real loss. A reset in a
// clean tree, a clean with nothing untracked, or a delete of files git still
// holds runs with no question.

import { join, winPath } from './repo'
import { segments } from './shell'

export type Risk =
  // uncommitted changes to tracked files; `staged` when the index is overwritten too
  | { kind: 'discard'; label: string; dir?: string; paths: string[]; staged: boolean }
  | { kind: 'clean'; label: string; dir?: string; args: string[] }
  // each ref is the remote branch a forced push rewrites; undefined is the upstream
  | { kind: 'push'; label: string; dir?: string; refs: { src: string; ref?: string }[] }
  | { kind: 'delete'; label: string; dir?: string; targets: string[] }

export type Loss = { label: string; effect: string; items: string[] }

const CD = /^(cd|set-location|pushd|sl)$/
const DELETERS = /^(rm|remove-item|ri|del|erase|rd|rmdir)$/
const MAX_TARGETS = 8

const tool = (word: string) => word.toLowerCase().replace(/\.(exe|cmd)$/, '')
const label = (words: string[]) => {
  const text = words.join(' ')
  return text.length > 60 ? `${text.slice(0, 57)}...` : text
}
const cluster = (arg: string, letter: string) => /^-[a-zA-Z]+$/.test(arg) && arg.includes(letter)

function gitRisk(words: string[], cd: string | undefined): Risk | undefined {
  let dir = cd
  let i = 1
  for (; i < words.length && words[i].startsWith('-'); i++) {
    if (words[i] === '-C' && words[i + 1]) dir = dir === undefined ? words[++i] : join(dir, words[++i])
    else if (words[i] === '-c') i++
  }
  const sub = words[i]
  const args = words.slice(i + 1)
  const has = (...flags: string[]) => args.some(a => flags.includes(a))
  const dashes = args.indexOf('--')
  const base = { label: label(['git', sub, ...args]), dir }
  const all: Risk = { kind: 'discard', ...base, paths: [], staged: true }

  if (sub === 'reset') return has('--hard') ? all : undefined
  if (sub === 'switch') return has('-f', '--force', '--discard-changes') ? all : undefined
  if (sub === 'checkout') {
    if (has('-f', '--force')) return all
    // A branch name matches no changed file, so `git checkout main` measures nothing.
    const paths = dashes >= 0 ? args.slice(dashes + 1) : args.filter(a => !a.startsWith('-'))
    // `git checkout <tree> -- <paths>` overwrites the index as well as the files.
    const fromTree = dashes > 0 && args.slice(0, dashes).some(a => !a.startsWith('-'))
    return paths.length ? { kind: 'discard', ...base, paths, staged: fromTree } : undefined
  }
  if (sub === 'restore') {
    const staged = has('--staged', '-S')
    if (staged && !has('--worktree', '-W')) return undefined // only unstages
    const paths =
      dashes >= 0 ? args.slice(dashes + 1) : args.filter((a, k) => !a.startsWith('-') && args[k - 1] !== '-s' && args[k - 1] !== '--source')
    return paths.length ? { kind: 'discard', ...base, paths, staged } : undefined
  }
  if (sub === 'clean') {
    if (has('--dry-run') || args.some(a => cluster(a, 'n'))) return undefined
    // The register module runs these flags again with -n: drop the ones that
    // would wait for input or switch the dry run back off.
    return { kind: 'clean', ...base, args: args.filter(a => a !== '-i' && a !== '--interactive' && !a.startsWith('--no-d')) }
  }
  if (sub === 'push') {
    const [remote, ...specs] = args.filter(a => !a.startsWith('-'))
    const forced = has('--force') || args.some(a => a.startsWith('--force-with-lease') || cluster(a, 'f')) || specs.some(s => s.startsWith('+'))
    if (!forced) return undefined
    const refs = specs.flatMap(spec => {
      const [src, dst = src] = spec.replace(/^\+/, '').split(':')
      const branch = dst.replace(/^refs\/heads\//, '')
      // These reach `git log` as a range: one that starts with a dash would read as an option.
      if (src.startsWith('-') || branch.startsWith('-')) return []
      return { src: src || 'HEAD', ref: branch === 'HEAD' ? undefined : `${remote}/${branch}` }
    })
    return { kind: 'push', ...base, refs: refs.length || specs.length ? refs : [{ src: 'HEAD' }] }
  }
  return undefined
}

// `rm -rf`, `Remove-Item -Recurse` and `rd /s`. A target that names a variable
// or the home folder cannot be measured from the command text, so it is left out.
function deleteRisk(words: string[], cd: string | undefined): Risk | undefined {
  let isRecursive = false
  const targets: string[] = []
  for (const arg of words.slice(1)) {
    const low = arg.toLowerCase()
    if (arg === '--recursive' || /^-[rRfivdI]*[rR][rRfivdI]*$/.test(arg) || (low.length > 1 && '-recurse'.startsWith(low)) || low === '/s') {
      isRecursive = true
    } else if (!arg.startsWith('-') && !arg.includes('>') && !/^\/[a-z]$/i.test(arg)) {
      targets.push(...arg.split(',').filter(t => t && !/^~|[$`%]/.test(t)))
    }
  }
  if (!isRecursive || !targets.length) return undefined
  return { kind: 'delete', label: label(words), dir: cd, targets: targets.slice(0, MAX_TARGETS) }
}

// The destructive calls in a command, each with the folder a leading `cd` or
// `git -C` puts it in.
export function risks(command: string): Risk[] {
  const out: Risk[] = []
  let cd: string | undefined
  for (const words of segments(command)) {
    const name = tool(words[0])
    if (CD.test(name) && words[1]) {
      cd = cd === undefined ? words[1] : join(cd, words[1])
      continue
    }
    const risk = name === 'git' ? gitRisk(words, cd) : DELETERS.test(name) ? deleteRisk(words, cd) : undefined
    if (risk) out.push(risk)
  }
  return out
}

// The register module's .catch fallback: if the hook throws or times out, fail
// closed for a command that looks like one of the above.
export const LOOKS_DESTRUCTIVE =
  /\bgit\b.*\b(reset\s+--hard|clean\b|push\b.*(\s-\w*f|--force|\s\+)|(checkout|switch|restore)\b)|\b(rm|remove-item|ri|del|erase|rd|rmdir)\s.*(\s-r|\s\/s)|\b(rm|rd|rmdir|del)\s+(-r|\/s)/i

// ── paths ─────────────────────────────────────────────────────────────────────
// `rel` against `dir`, with `.` and `..` worked out: Z:/repo + ./build/ → Z:/repo/build
export function resolve(dir: string, rel: string): string {
  const full = winPath(rel).startsWith('/') ? winPath(rel) : join(dir, rel)
  const parts: string[] = []
  for (const part of full.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.' && part !== '') parts.push(part)
  }
  return (full.startsWith('/') ? '/' : '') + parts.join('/')
}

export const hasGlob = (path: string) => /[*?[]/.test(path)

// Where to run git for a delete target, and the pathspec to give it: the folder
// above the target (or above its first wildcard), and the rest.
export function locate(path: string): { cwd: string; spec: string } {
  const glob = path.search(/[*?[]/)
  const cut = path.lastIndexOf('/', glob < 0 ? path.length : glob)
  return { cwd: path.slice(0, cut) || '/', spec: path.slice(cut + 1) || '.' }
}

// ── git's answers ─────────────────────────────────────────────────────────────
const lines = (text: string) => text.split('\n').map(l => l.replace(/\r$/, '')).filter(l => l.trim())
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const name = (line: string) => line.slice(3).split(' -> ').pop()!.trim()

// `git status --porcelain`: tracked files with uncommitted changes. Without
// `staged`, only the ones whose working copy differs (the second status letter).
export const changed = (status: string, staged: boolean) =>
  lines(status).filter(l => !l.startsWith('??') && !l.startsWith('!!') && (staged || l[1] !== ' ')).map(name)

export const untracked = (status: string) => lines(status).filter(l => l.startsWith('??')).map(name)

export function discarded(risk: string, status: string, staged: boolean): Loss[] {
  const files = changed(status, staged)
  return files.length ? [{ label: risk, effect: `discard uncommitted changes in ${count(files.length, 'file')}`, items: files }] : []
}

// `git clean -n` with the command's own flags: "Would remove <path>" per path.
export function cleaned(risk: string, dryRun: string): Loss[] {
  const paths = lines(dryRun).flatMap(l => /^Would remove (.+)$/.exec(l.trim())?.[1] ?? [])
  return paths.length ? [{ label: risk, effect: `delete ${count(paths.length, 'untracked path')}`, items: paths }] : []
}

// `git log --oneline <src>..<ref>`: commits on the remote branch that the push leaves out.
export function dropped(risk: string, ref: string, log: string): Loss[] {
  const commits = lines(log).map(l => l.trim())
  return commits.length ? [{ label: risk, effect: `drop ${count(commits.length, 'commit')} from ${ref} (as of the last fetch)`, items: commits }] : []
}

// `git status --porcelain -- <target>`, one per target: what a delete takes that
// no commit holds. Files git tracks and that are unchanged come back with a checkout.
export function deleted(risk: string, statuses: string[]): Loss[] {
  const items = statuses.flatMap(s => [...untracked(s).map(p => `${p} (untracked)`), ...changed(s, true).map(p => `${p} (uncommitted changes)`)])
  return items.length ? [{ label: risk, effect: `delete ${count(items.length, 'path')} that no commit holds`, items }] : []
}

export const wholeRepos = (risk: string, repos: string[]): Loss[] =>
  repos.length
    ? [{ label: risk, effect: `delete ${count(repos.length, 'whole repository', 'whole repositories')}, with every unpushed commit, branch and stash`, items: repos }]
    : []

// ── the question, and the answer the model reads ──────────────────────────────
const MAX_ITEMS = 10

export function question(losses: Loss[]): string {
  const blocks = losses.map(l => {
    const shown = l.items.slice(0, MAX_ITEMS).map(item => `• ${item}`)
    if (l.items.length > MAX_ITEMS) shown.push(`• and ${l.items.length - MAX_ITEMS} more`)
    return [`"${l.label}" would ${l.effect}:`, ...shown].join('\n')
  })
  return `Claude wants to run a command that destroys work.\n${blocks.join('\n')}\nRun it?`
}

// `answer` is the text the user typed under Other, or empty for a plain refusal.
export function refusal(losses: Loss[], answer: string): string {
  const what = losses.map(l => `"${l.label}" would ${l.effect} (${l.items.slice(0, 5).join(', ')}${l.items.length > 5 ? ', ...' : ''})`).join('; ')
  return answer
    ? `guard: the user did not approve this command. ${what}. They answered: "${answer}". Follow that answer.`
    : `guard: the user did not approve this command. ${what}. Do not get the same result another way. ` +
        'Tell the user what you wanted to undo, and ask what to keep.'
}
