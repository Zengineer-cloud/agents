import type { EngineInterface, Register } from 'claude-code'

import { type SpecFile, excerpt, newestSpec, notRepoLine } from './rules'

const LOCKFILES: [string, string][] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['package-lock.json', 'npm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
]
const SKIP = new Set(['node_modules', '.git', '.claude', 'dist', '.astro', '.wrangler'])

// A reload starts this over, so the first prompt after one gets the note again.
let isFirstPrompt = true

async function lockfileIn($: EngineInterface, dir: string): Promise<string | undefined> {
  const found = await Promise.all(LOCKFILES.map(([file]) => $.fs.exists(`${dir}/${file}`).catch(() => false)))
  const i = found.indexOf(true)
  return i < 0 ? undefined : LOCKFILES[i][1]
}

// The package manager at the repo root, or in one folder below it (benhickman.dev/astro).
async function packageManager($: EngineInterface, top: string): Promise<string | undefined> {
  const atRoot = await lockfileIn($, top)
  if (atRoot) return atRoot
  const entries = await $.fs.list(top).catch(() => [])
  const dirs = entries.filter(x => x.kind === 'dir' && !SKIP.has(x.name)).slice(0, 15)
  const names = await Promise.all(dirs.map(d => lockfileIn($, `${top}/${d.name}`)))
  const i = names.findIndex(Boolean)
  return i < 0 ? undefined : `${names[i]} in ${dirs[i].name}/`
}

async function specNote($: EngineInterface, top: string): Promise<string | undefined> {
  const entries = await $.fs.list(`${top}/specs`).catch(() => [])
  const found = await Promise.all(
    entries.map(async (entry): Promise<SpecFile | undefined> => {
      if (entry.kind === 'file' && entry.name.endsWith('.md')) return { path: `specs/${entry.name}`, mtimeMs: entry.mtimeMs }
      if (entry.kind !== 'dir') return undefined
      const status = await $.fs.stat(`${top}/specs/${entry.name}/status.md`).catch(() => undefined)
      return status ? { path: `specs/${entry.name}/status.md`, mtimeMs: status.mtimeMs } : undefined
    }),
  )
  const newest = newestSpec(found.filter((f): f is SpecFile => f !== undefined))
  if (!newest) return undefined
  const text = await $.fs.read(`${top}/${newest.path}`).catch(() => undefined)
  return typeof text === 'string' ? `Latest spec, ${newest.path}:\n${excerpt(text)}` : undefined
}

// The repo's top folder and branch, or neither outside a repo. One git call
// answers both; in a repo with no commits it exits 128 but still prints them.
async function place($: EngineInterface, cwd: string): Promise<{ top?: string; branch?: string }> {
  const r = await $.process.run(['git', 'rev-parse', '--show-toplevel', '--abbrev-ref', 'HEAD'], { cwd, timeoutMs: 8000 }).catch(() => undefined)
  const [top, branch] = (r?.stdout ?? '').trim().split(/\r?\n/)
  return { top: top || undefined, branch }
}

// The parent folder (Z:\github_projects): name its repos and the absolute-cd rule.
async function notRepo($: EngineInterface, cwd: string): Promise<string> {
  const entries = await $.fs.list(cwd).catch(() => [])
  const dirs = entries.filter(x => x.kind === 'dir' && !x.name.startsWith('.') && !x.name.startsWith('_'))
  const isRepo = await Promise.all(dirs.map(d => $.fs.exists(`${cwd}/${d.name}/.git`).catch(() => false)))
  return notRepoLine(cwd, dirs.filter((_, i) => isRepo[i]).map(d => d.name))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'where',
      description: 'Show the repo, package manager, branch and latest spec for this session',
    })
    return next(e)
  })

  on('command.run', { command: 'where' }, async $ => {
    const cwd = await $.session.cwd()
    const { top, branch } = await place($, cwd)
    if (!top) return { text: await notRepo($, cwd) }
    const [pm, note] = await Promise.all([packageManager($, top), specNote($, top)])
    const line = [top.split('/').pop(), pm ?? 'no lockfile', branch].filter(Boolean).join(' · ')
    return { text: [line, note].filter(Boolean).join('\n\n') }
  })

  // The first typed prompt (or Remote Control one) also carries what Claude Code
  // does not send itself: the newest spec note, or that this folder is no repo.
  on('prompt.submit', async ($, e, next) => {
    if (!isFirstPrompt || (e.origin.kind !== 'composer' && e.origin.kind !== 'bridge')) return next(e)
    isFirstPrompt = false
    const note = await $.session
      .cwd()
      .then(async cwd => {
        const { top } = await place($, cwd)
        return top ? specNote($, top) : notRepo($, cwd)
      })
      .catch(() => undefined)
    return note ? next({ ...e, context: [...(e.context ?? []), `session-context:\n${note}`] }) : next(e)
  })
}
