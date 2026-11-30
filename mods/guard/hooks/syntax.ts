// Pure rules for shell syntax: no `$`, so `claude plugin test` can run them directly.
// Each rule answers a deny reason (the call never runs) or a note the model reads
// after the result. Deny only what is certain to fail; note what is only likely.

export type Verdict = { deny: string } | { note: string } | undefined

const HEREDOC_MAX_LINES = 40

// Drop quoted spans so text inside strings ("try pwsh", 'Z:\dir') doesn't match.
// A scan, not a regex: a regex reads an unclosed quote to the end once per quote
// character, which is quadratic. Here the first unclosed quote of a kind marks
// the rest of that kind as plain text.
export function stripQuoted(command: string): string {
  let out = ''
  const unclosed = new Set<string>()
  for (let i = 0; i < command.length; i++) {
    const q = command[i]
    if ((q !== '"' && q !== "'") || unclosed.has(q)) {
      out += q
      continue
    }
    let j = i + 1
    while (j < command.length && command[j] !== q) j += command[j] === '\\' ? 2 : 1
    if (j >= command.length) {
      unclosed.add(q)
      out += q
    } else {
      out += '""'
      i = j
    }
  }
  return out
}

// Every unbounded run below stops at a character the pattern needs next, or at a
// bound, so one long command can't make a rule backtrack quadratically.
const INLINE_SCRIPT =
  /(^|[\s;&|(])(python3?|py|node)(\.exe)?\s+(-c\s|-e\s|--eval\s|-\s*<<|-\s*$|<<)/m
const WRITES_FILES =
  /writeFileSync|writeFile\(|appendFileSync|\.write_text\(|\.write_bytes\(|open\([^),\n]*,\s*['"][wa]|\bshutil\.(copy|move)/
// A command that names a temp folder is working on a throwaway file (a PR body, a
// fixture), where the diff and the formatter don't matter. The rule reads text and
// can't see which file a script writes, so naming one is enough to pass.
const TEMP_FOLDER =
  /\$\{?(TEMP|TMP|TMPDIR)\b|%TE?MP%|(^|[\s'"=(,])\/tmp\/|AppData[\\/]+Local[\\/]+Temp[\\/]|\btmpdir\(\)|\btempfile\.|[\\/]scratchpad[\\/]/i

export function bash(command: string): Verdict {
  const lines = command.split('\n').length
  const hasHeredoc = /<<-?\s*['"]?\w+['"]?/.test(command)

  if (INLINE_SCRIPT.test(command) && WRITES_FILES.test(command) && !TEMP_FOLDER.test(command)) {
    return {
      deny:
        'guard: this inline script edits files. Use the Edit or Write tool instead, so the diff shows, ' +
        'the formatter hook runs, and Claude keeps an accurate view of the file. For a large mechanical change, ' +
        'Write the script to the scratchpad first and run it from there.',
    }
  }
  if (hasHeredoc && lines > HEREDOC_MAX_LINES) {
    return {
      deny:
        `guard: this heredoc is ${lines} lines. Long heredocs fail in this shell with "unexpected EOF". ` +
        'Write the content to a file with the Write tool (the scratchpad is fine), then run or cat that file.',
    }
  }
  if (/(^|[\s;&|])pwsh(\.exe)?(\s|$)/.test(stripQuoted(command))) {
    return {
      deny:
        'guard: pwsh (PowerShell 7) is not installed here. Use the PowerShell tool, which runs Windows PowerShell 5.1.',
    }
  }
  if (/(^|[\s;&|])tar\s[^|;&\n]{0,300}\s['"]?[A-Za-z]:[\\/]/.test(command) && !/--force-local/.test(command)) {
    return {
      deny:
        'guard: GNU tar reads "C:" as a remote host. Add --force-local, or use a /c/... path.',
    }
  }
  if (/(^|\s)[A-Za-z]:\\[^\s'"]/.test(stripQuoted(command))) {
    return {
      note:
        'guard: Bash removes unquoted backslashes, so a path like Z:\\dir\\file becomes Z:dirfile. ' +
        'In Bash, write /z/dir/file or Z:/dir/file, or quote the Windows path.',
    }
  }
  return undefined
}

// The PowerShell tool's own description states the 5.1 limits (&&, ||, ??, ?.,
// 2>&1 on native programs), so no rule here repeats them.
//
// The body of git commit -m @'...'@: the opener by regex, the close by indexOf,
// so an unclosed here-string is read to the end once.
function hereStringBody(command: string): string | undefined {
  const open = /git\s+commit\b[^\n]{0,300}?-m\s+@(['"])\r?\n/.exec(command)
  if (!open) return undefined
  const start = open.index + open[0].length
  const close = command.indexOf(`\n${open[1]}@`, start - 1)
  return close < 0 ? undefined : command.slice(start, close)
}

export function powershell(command: string): Verdict {
  if (hereStringBody(command)?.includes('"')) {
    return {
      deny:
        'guard: PowerShell 5.1 splits a native argument at embedded double quotes, so git reads parts of this ' +
        'message as pathspecs. Write the message to a file with the Write tool and run git commit -F <file>.',
    }
  }
  return undefined
}
