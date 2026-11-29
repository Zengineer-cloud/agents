import type { Register } from 'claude-code'

import { MARK, MENTIONS_SECRET, addsMark, envDump, isSecretFile, redact, shellRead } from './rules'

const READ_DENY = (file: string) =>
  `secret-shield: ${file} holds secrets, so its contents stay out of the transcript. ` +
  'If you need a value, ask the user. If you need the variable names, read the .example or .template file.'
const MARK_DENY = (file: string) =>
  `secret-shield: this edit would write "${MARK}" into ${file}. The marker stands in for a value you never saw, ` +
  'so writing it would destroy that value. Edit only the lines you need and leave redacted lines as they are. ' +
  'If the file really needs the marker text, ask the user.'

function shellGuard(command: string): string | undefined {
  const file = shellRead(command)
  if (file) return READ_DENY(file)
  if (envDump(command)) {
    return 'secret-shield: dumping every environment variable would print secrets. Read the one variable you need by name.'
  }
  return undefined
}

// If a guard throws or times out, the engine would skip it and run the call:
// MENTIONS_SECRET says when to fail closed instead.
const FAILED = 'secret-shield could not check this command, so it did not run. Run a narrower command, or ask the user.'
const UNSCANNED = 'secret-shield could not scan this tool output for secrets, so it hid all of it. Rerun with less output (head, a filter, a smaller file).'

export const register: Register = on => {
  on('tool.call', { tool: 'Read' }, ($, e, next) =>
    isSecretFile(e.file_path) ? { deny: READ_DENY(e.file_path) } : next(e),
  )

  // What Claude read may hold MARK in place of a value: don't let it write that back.
  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    if (!e.content.includes(MARK)) return next(e)
    const before = await $.fs.read(e.file_path).catch(() => undefined)
    return addsMark(typeof before === 'string' ? before : '', e.content) ? { deny: MARK_DENY(e.file_path) } : next(e)
  })

  on('tool.call', { tool: 'Edit' }, ($, e, next) =>
    addsMark(e.old_string, e.new_string) ? { deny: MARK_DENY(e.file_path) } : next(e),
  )

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const deny = shellGuard(e.command)
    return deny ? { deny } : next(e)
  }).catch(($, e, next) => (MENTIONS_SECRET.test(e.command) ? { deny: FAILED } : next(e)))

  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const deny = shellGuard(e.command)
    return deny ? { deny } : next(e)
  }).catch(($, e, next) => (MENTIONS_SECRET.test(e.command) ? { deny: FAILED } : next(e)))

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
}
