// Pure logic for session-context: the short notes Claude reads with the first
// prompt. Claude Code sends git status and recent commits itself, so these are
// only what it does not send.

export function notRepoLine(dir: string, repos: readonly string[]): string {
  const list = repos.length ? ` It holds ${repos.length} repos (${repos.slice(0, 12).join(', ')}${repos.length > 12 ? ', ...' : ''}).` : ''
  return `Folder ${dir} is not a git repo.${list} Start each repo command with an absolute cd, for example: cd /z/github_projects/<repo> && ...`
}

export type SpecFile = { path: string; mtimeMs: number }

// The newest spec status: specs/<slug>/status.md, or a specs/<slug>.md file.
export const newestSpec = (files: readonly SpecFile[]) =>
  [...files].sort((a, b) => b.mtimeMs - a.mtimeMs)[0]

// The first lines of a note, front matter and blank lines dropped.
export function excerpt(text: string, maxLines = 12): string {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
  const lines = body.split(/\r?\n/).filter(l => l.trim())
  return lines.slice(0, maxLines).join('\n') + (lines.length > maxLines ? '\n...' : '')
}
