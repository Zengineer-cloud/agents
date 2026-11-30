import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'

import { LOOKS_DESTRUCTIVE, type Loss, type Risk, cleaned, deleted, discarded, dropped, hasGlob, locate, question, refusal, resolve, risks, wholeRepos } from './loss'
import { type SpecFile, excerpt, newestSpec, notRepoLine } from './notes'
import { LOOKS_LIKE_INSTALL, type Pkg, fromCommand, fromManifestEdit, isManifest } from './packages'
import { CHANGES_BRANCH, LOCKFILES, type Pm, ancestors, join, pmCalls, verdict, winPath } from './repo'
import { MARK, MENTIONS_SECRET, addsMark, envDump, gitSteps, isSecretFile, pushedSecrets, redact, shellRead, untrackedSecrets } from './secrets'
import { type Verdict, bash, powershell } from './syntax'

// ── where: repo · package manager · branch ────────────────────────────────────
// The line's text, for the band the Desktop Code tab draws in place of a status line.
const line = atom({ plugin: 'guard', key: 'line' } as const, null as string | null)

// The one lockfile check in this mod: the nearest lockfile at or above `dir`
// names the package manager. A folder's lockfiles are checked at once.
async function repoPm($: EngineInterface, dir: string): Promise<Pm | undefined> {
  for (const folder of ancestors(dir)) {
    const found = await Promise.all(LOCKFILES.map(([file]) => $.fs.exists(`${folder}/${file}`).catch(() => false)))
    const i = found.indexOf(true)
    if (i >= 0) return LOCKFILES[i][1]
  }
  return undefined
}

// The repo's top folder, and the line for `dir`. One git call answers the repo
// and the branch; in a repo with no commits it exits 128 but still prints both.
async function place($: EngineInterface, dir: string): Promise<{ top?: string; text: string }> {
  const r = await $.process.run(['git', 'rev-parse', '--show-toplevel', '--abbrev-ref', 'HEAD'], { cwd: dir, timeoutMs: 10000 }).catch(() => undefined)
  const [top, branch] = (r?.stdout ?? '').trim().split(/\r?\n/)
  if (!top) return { text: `${winPath(dir).split('/').pop()} · not a repo` }
  return { top, text: [top.split('/').pop(), (await repoPm($, dir)) ?? 'no lockfile', branch].filter(Boolean).join(' · ') }
}

// The folder the status line shows. A reload clears it, so the next command redraws.
let shownFor: string | undefined

async function showStatus($: EngineInterface, dir: string) {
  shownFor = dir
  const { text } = await place($, dir)
  $.ui.status(text)
  await update($, line, () => text)
}

// Redraw only when what the line shows can have changed: the folder, the branch,
// or the lockfile. Most commands start with `cd`, so matching cd redrew every time.
async function afterCommand($: EngineInterface, command: string) {
  const dir = await $.session.cwd()
  if (dir !== shownFor || CHANGES_BRANCH.test(command) || pmCalls(command).calls.length) await showStatus($, dir)
}

// ── notes for the first prompt, and /where ────────────────────────────────────
// A reload starts this over, so the first prompt after one gets the note again.
let isFirstPrompt = true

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

// The parent folder (Z:\github_projects): name its repos and the absolute-cd rule.
async function notRepo($: EngineInterface, cwd: string): Promise<string> {
  const entries = await $.fs.list(cwd).catch(() => [])
  const dirs = entries.filter(x => x.kind === 'dir' && !x.name.startsWith('.') && !x.name.startsWith('_'))
  const isRepo = await Promise.all(dirs.map(d => $.fs.exists(`${cwd}/${d.name}/.git`).catch(() => false)))
  return notRepoLine(cwd, dirs.filter((_, i) => isRepo[i]).map(d => d.name))
}

// ── packages: ask before anything is installed ────────────────────────────────
const INSTALL = 'Install'
const DECLINE = "Don't install"

// Packages the user approved in this session, by "manager:name". A reload asks again.
const approved = new Set<string>()
const key = (p: Pkg) => `${p.manager}:${p.name}`

// Asks the user in Claude Code's own dialog. Answers a deny reason, or undefined
// when every package is approved. Anything but "Install" is a refusal.
async function gate($: EngineInterface, what: string, pkgs: Pkg[]): Promise<string | undefined> {
  const fresh = pkgs.filter(p => !approved.has(key(p)))
  if (!fresh.length) return undefined
  const list = fresh.map(p => `• ${p.name}  (${p.manager})\n  ${p.link}`).join('\n')
  const question = `${what} Check each one first:\n${list}\nInstall ${fresh.length === 1 ? 'it' : 'them'}?`
  let answer = ''
  try {
    answer = await $.ui.ask(question, { header: 'Packages', options: [INSTALL, DECLINE] })
  } catch {
    // dismissed, or nobody to ask (claude -p): treat as not approved
  }
  if (answer === INSTALL) {
    fresh.forEach(p => approved.add(key(p)))
    // The engine already heads a toast with the plugin's name.
    $.ui.toast(`Approved ${fresh.map(p => `${p.name} (${p.manager})`).join(', ')}`)
    return undefined
  }
  const names = fresh.map(p => `${p.name} (${p.link})`).join(', ')
  return answer && answer !== DECLINE
    ? `guard: the user did not approve installing ${names}. They answered: "${answer}". Follow that answer.`
    : `guard: the user did not approve installing ${names}. Do not install it another way. ` +
        'Tell the user why you wanted it and what you can do without it.'
}

// Runners like npx use the project's own copy when one is installed.
async function localBins($: EngineInterface, command: string): Promise<(name: string) => boolean> {
  const found = new Set<string>()
  try {
    const cwd = await $.session.cwd()
    for (const m of command.matchAll(/\b(?:npx|bunx|npm\s+exec)\s+(?:-\S+\s+)*((?:@[\w.-]+\/)?[\w.-]+)/g)) {
      const bin = m[1].replace(/^@[\w.-]+\//, '')
      if (await $.fs.exists(`${cwd}/node_modules/.bin/${bin}`)) found.add(m[1])
    }
  } catch {
    // no file system here: assume nothing is installed, so the user is asked
  }
  return name => found.has(name)
}

async function installDeny($: EngineInterface, command: string): Promise<string | undefined> {
  const pkgs = fromCommand(command, await localBins($, command))
  return pkgs.length ? gate($, 'Claude wants to install packages on this machine.', pkgs) : undefined
}

// The side door: add a dependency to a manifest, then run a plain install.
async function manifestDeny($: EngineInterface, path: string, edit: { old?: string; new: string; whole: boolean }) {
  if (!isManifest(path)) return undefined
  const before = await $.fs.read(path).catch(() => undefined)
  const pkgs = fromManifestEdit(path, { ...edit, before: typeof before === 'string' ? before : undefined })
  return pkgs.length ? gate($, `Claude wants to add dependencies to ${path}.`, pkgs) : undefined
}

// ── secrets ───────────────────────────────────────────────────────────────────
const READ_DENY = (file: string) =>
  `guard: ${file} holds secrets, so its contents stay out of the transcript. ` +
  'If you need a value, ask the user. If you need the variable names, read the .example or .template file.'
const MARK_DENY = (file: string) =>
  `guard: this edit would write "${MARK}" into ${file}. The marker stands in for a value you never saw, ` +
  'so writing it would destroy that value. Edit only the lines you need and leave redacted lines as they are. ' +
  'If the file really needs the marker text, ask the user.'
const UNSCANNED = 'guard could not scan this tool output for secrets, so it hid all of it. Rerun with less output (head, a filter, a smaller file).'

async function git($: EngineInterface, cwd: string, args: string[]): Promise<string | undefined> {
  const r = await $.process.run(['git', ...args], { cwd, timeoutMs: 15000 }).catch(() => undefined)
  return r?.exitCode === 0 ? r.stdout : undefined
}

// Before git add -A / git add . : untracked secret files that .gitignore misses.
// Before git push: secret files inside the commits about to leave.
async function gitDeny($: EngineInterface, command: string): Promise<string | undefined> {
  const { stagesAll, pushes } = gitSteps(command)
  if (!stagesAll && !pushes) return undefined
  const cwd = await $.session.cwd()
  const { cd } = pmCalls(command)
  const dir = cd === undefined ? cwd : join(cwd, cd)
  if (stagesAll) {
    const risky = untrackedSecrets((await git($, dir, ['status', '--porcelain', '--untracked-files=all'])) ?? '')
    if (risky.length) {
      return `guard: ${risky.join(', ')} would be staged, and ${risky.length === 1 ? 'it looks' : 'they look'} like secrets. ` +
        'Add them to .gitignore first, or stage files by name.'
    }
  }
  if (pushes) {
    const files =
      (await git($, dir, ['log', '@{u}..HEAD', '--name-only', '--format='])) ??
      (await git($, dir, ['log', 'origin/HEAD..HEAD', '--name-only', '--format=']))
    const risky = pushedSecrets(files ?? '')
    if (risky.length) {
      return `guard: the commits to push touch ${risky.join(', ')}, which look like secrets. ` +
        'Stop and show the user. Do not push until they decide.'
    }
  }
  return undefined
}

// ── loss: ask before a command destroys work ──────────────────────────────────
const RUN = 'Run it'
const CANCEL = "Don't run"
const MAX_RISKS = 4
const MAX_CHILDREN = 50

// A folder in no repo may hold repos one level down (the parent Z:\github_projects).
async function reposUnder($: EngineInterface, path: string): Promise<string[]> {
  const entries = await $.fs.list(path).catch(() => [])
  const dirs = entries.filter(x => x.kind === 'dir').slice(0, MAX_CHILDREN)
  const isRepo = await Promise.all(dirs.map(d => $.fs.exists(`${path}/${d.name}/.git`).catch(() => false)))
  return dirs.filter((_, i) => isRepo[i]).map(d => `${path}/${d.name}`)
}

// What git says the call would take. Every git call here only reads; a call that
// fails (not a repo, no upstream) measures nothing, and the command runs.
async function measure($: EngineInterface, cwd: string, risk: Risk): Promise<Loss[]> {
  const dir = risk.dir === undefined ? winPath(cwd) : join(cwd, risk.dir)
  if (risk.kind === 'discard') {
    const paths = risk.paths.length ? ['--', ...risk.paths] : []
    return discarded(risk.label, (await git($, dir, ['status', '--porcelain', '--untracked-files=no', ...paths])) ?? '', risk.staged)
  }
  if (risk.kind === 'clean') return cleaned(risk.label, (await git($, dir, ['clean', '-n', ...risk.args])) ?? '')
  if (risk.kind === 'push') {
    const upstream = (await git($, dir, ['rev-parse', '--abbrev-ref', '@{u}']))?.trim()
    const found = await Promise.all(
      risk.refs.map(async ({ src, ref = upstream }) =>
        ref ? dropped(risk.label, ref, (await git($, dir, ['log', '--oneline', '--no-decorate', '--end-of-options', `${src}..${ref}`])) ?? '') : [],
      ),
    )
    return found.flat()
  }
  const repos: string[] = []
  const statuses: string[] = []
  await Promise.all(
    risk.targets.map(async target => {
      const path = resolve(dir, target)
      if (!hasGlob(path) && (await $.fs.exists(`${path}/.git`).catch(() => false))) {
        repos.push(path)
        return
      }
      const { cwd: at, spec } = locate(path)
      const status = await git($, at, ['status', '--porcelain', '--', spec])
      if (status !== undefined) statuses.push(status)
      else if (!hasGlob(path)) repos.push(...(await reposUnder($, path)))
    }),
  )
  return [...wholeRepos(risk.label, repos), ...deleted(risk.label, statuses)]
}

// Asks only when something would be lost. Anything but "Run it" is a refusal,
// a dismissed dialog and a run with nobody to ask (claude -p) included.
async function lossDeny($: EngineInterface, command: string): Promise<string | undefined> {
  const found = risks(command).slice(0, MAX_RISKS)
  if (!found.length) return undefined
  const cwd = await $.session.cwd()
  const losses = (await Promise.all(found.map(risk => measure($, cwd, risk)))).flat()
  if (!losses.length) return undefined
  let answer = ''
  try {
    answer = await $.ui.ask(question(losses), { header: 'Data loss', options: [RUN, CANCEL] })
  } catch {
    // dismissed, or nobody to ask: treat as not approved
  }
  return answer === RUN ? undefined : refusal(losses, answer === CANCEL ? '' : answer)
}

// ── shell commands: every rule, cheapest first, the questions to the user last ─
async function lockDeny($: EngineInterface, command: string): Promise<string | undefined> {
  const { cd, calls } = pmCalls(command)
  if (!calls.length) return undefined
  const cwd = await $.session.cwd()
  const base = cd === undefined ? cwd : join(cwd, cd)
  for (const call of calls) {
    const dir = call.subdir ? join(base, call.subdir) : base
    const reason = verdict(call, await repoPm($, dir), winPath(dir))
    if (reason) return reason
  }
  return undefined
}

async function shellDeny($: EngineInterface, command: string, syntax: Verdict): Promise<string | undefined> {
  if (syntax && 'deny' in syntax) return syntax.deny
  const file = shellRead(command)
  if (file) return READ_DENY(file)
  if (envDump(command)) return 'guard: dumping every environment variable would print secrets. Read the one variable you need by name.'
  return (await gitDeny($, command)) ?? (await lockDeny($, command)) ?? (await installDeny($, command)) ?? (await lossDeny($, command))
}

// After the command ran: redraw the line, and attach a syntax note for the model.
async function afterShell($: EngineInterface, command: string, syntax: Verdict, result: ToolCallResult): Promise<ToolCallResult> {
  await afterCommand($, command)
  return syntax && 'note' in syntax && result.deny === undefined ? { ...result, context: [...(result.context ?? []), syntax.note] } : result
}

// If a guard throws or times out, the engine would skip it and run the call.
// Fail closed for a command that names a secret, looks like an install or looks
// destructive, and for a manifest edit; let the rest through.
const isRisky = (command: string) => MENTIONS_SECRET.test(command) || LOOKS_LIKE_INSTALL.test(command) || LOOKS_DESTRUCTIVE.test(command)
const FAILED =
  'guard could not check this call, so it did not run. Run a narrower command, and ask the user before installing or deleting anything.'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'where', description: 'Show the repo, package manager, branch and latest spec for this session' })
    const result = await next(e)
    await showStatus($, e.cwd)
    return result
  })

  on('command.run', { command: 'where' }, async $ => {
    const cwd = await $.session.cwd()
    const { top, text } = await place($, cwd)
    if (!top) return { text: await notRepo($, cwd) }
    return { text: [text, await specNote($, top)].filter(Boolean).join('\n\n') }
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
    return note ? next({ ...e, context: [...(e.context ?? []), `guard:\n${note}`] }) : next(e)
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const syntax = bash(e.command)
    const deny = await shellDeny($, e.command, syntax)
    return deny ? { deny } : afterShell($, e.command, syntax, await next(e))
  }).catch(($, e, next) => (next.called || !isRisky(e.command) ? next(e) : { deny: FAILED }))

  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const syntax = powershell(e.command)
    const deny = await shellDeny($, e.command, syntax)
    return deny ? { deny } : afterShell($, e.command, syntax, await next(e))
  }).catch(($, e, next) => (next.called || !isRisky(e.command) ? next(e) : { deny: FAILED }))

  on('tool.call', { tool: 'Read' }, ($, e, next) =>
    isSecretFile(e.file_path) ? { deny: READ_DENY(e.file_path) } : next(e),
  )

  // What Claude read may hold MARK in place of a value: don't let it write that back.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    if (addsMark(e.old_string, e.new_string)) return { deny: MARK_DENY(e.file_path) }
    const deny = await manifestDeny($, e.file_path, { old: e.old_string, new: e.new_string, whole: false })
    return deny ? { deny } : next(e)
  }).catch(($, e, next) => (next.called || !isManifest(e.file_path) ? next(e) : { deny: FAILED }))

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    if (e.content.includes(MARK)) {
      const before = await $.fs.read(e.file_path).catch(() => undefined)
      if (addsMark(typeof before === 'string' ? before : '', e.content)) return { deny: MARK_DENY(e.file_path) }
    }
    const deny = await manifestDeny($, e.file_path, { new: e.content, whole: true })
    return deny ? { deny } : next(e)
  }).catch(($, e, next) => (next.called || !isManifest(e.file_path) ? next(e) : { deny: FAILED }))

  // Scrub token shapes from tool output before the transcript keeps it. The
  // stored row is also what the model reads, so the value never reaches it.
  on('session.append', { door: 'tool-result' }, async ($, e, next) => {
    let total = 0
    const scrub = (text: string) => {
      const r = redact(text)
      total += r.count
      return r.text
    }
    const content = e.message.content.map(block => {
      if (block.type === 'text' && typeof block.text === 'string') return { ...block, text: scrub(block.text) }
      if (block.type !== 'tool_result') return block
      const inner = block.content
      if (typeof inner === 'string') return { ...block, content: scrub(inner) }
      if (!Array.isArray(inner)) return block
      return { ...block, content: inner.map(c => (c.type === 'text' ? { ...c, text: scrub(c.text) } : c)) }
    })
    if (!total) return next(e)
    // The engine already heads a toast with the plugin's name.
    $.ui.toast(`Hid ${total} secret value${total === 1 ? '' : 's'} in a tool result`)
    return next({ ...e, message: { ...e.message, content } })
  }).catch(($, e, next) => {
    // Skipped, this hook would store the output unscanned: hide all of it instead.
    const content = e.message.content.map(block => {
      if (block.type === 'text') return { ...block, text: UNSCANNED }
      return block.type === 'tool_result' ? { ...block, content: UNSCANNED } : block
    })
    return next({ ...e, message: { ...e.message, content } })
  })

  // The terminal has the status line. Every other surface gets one dim line
  // above the prompt, under whatever the engine and the plugins beneath draw.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    if (e.surface === 'terminal') return below
    const text = await read($, line)
    if (text === null) return below
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {below}
        <Text dimColor>{text}</Text>
      </Box>
    )
  })
}
