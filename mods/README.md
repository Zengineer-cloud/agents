# mods

User-level Claude Code mods: plugins of function hooks that load into every
session on this machine, whatever repo it runs in. The scaffold (`../scaffold`)
sets each repo's rules; these mods fix the friction that repeats across all of
them. Each rule came out of an audit of 65 real sessions (2026-07 to 2026-10).

There are four mods. `guard` holds every rule on tool calls; its rows below are
its five parts. `context-meter` is the context band. `replay` steps through the
edits of a turn. `progress` shows the tasks, the factory stage and the agents.

| Mod | What it does | Why |
| :- | :- | :- |
| `guard`: shell | Denies shell mistakes that are certain to fail on Windows: long heredocs, inline scripts that edit files (a command that names a temp folder passes), `pwsh`, `tar C:` in Bash, and a PowerShell here-string commit message with double quotes. Notes backslash paths in Bash. The PowerShell 5.1 limits (`&&`, `\|\|`, `??`, `?.`, `2>&1`) have no rule: the PowerShell tool's own description states them. | 40+ shell failures and 30+ fragile script edits |
| `guard`: packages | Asks you before any package install (npm, pnpm, yarn, bun, npx, dlx, pip, uv, pipx, cargo, go, gem, winget, choco, scoop, PowerShell Gallery), with a registry link per package. Also asks when an Edit or Write adds a dependency to `package.json` or `requirements*.txt`. Lockfile restores (`npm ci`, `pnpm install`, `pip install -r`) pass. Redirects and shell variables (`*> $null`, `2>$null`) are never read as package names. | Nothing gets installed without you looking at it first |
| `guard`: secrets | Denies reads of secret files, by the Read tool and in the shell (`cat .env`, `Get-Content .env.local`, an inline script that opens one), in every repo, with or without a Read deny rule. A property named env (`process.env.HOME`, `import.meta.env.X`, `$env:NAME`) is not a file and passes. Denies full env dumps. Before `git add -A` or `git add .` it denies while an untracked file looks like a secret, and before `git push` while the commits to push hold one. Hides token values in tool output before the transcript keeps them: values under a secret-named key, private key blocks, and known token shapes (Authorization headers, JWTs, GitHub, Slack, AWS, Anthropic, OpenAI, Sanity, Twitch). Source code that only names a secret (`secret: string`, `Promise<string>`, `MAX_RESPONSE_TOKENS`) stays readable; a quoted value, or one with digits, is still hidden. | A live Twitch token and Sanity/Turnstile secrets ended up in transcripts |
| `guard`: repo | Denies dependency changes with the wrong package manager, or from a folder with no lockfile (the parent `Z:\github_projects`). Shows `repo · package manager · branch`: in the status line, and as a dim line above the prompt in the Desktop Code tab, which draws no plugin status lines. `/where` prints the same line and the newest `specs/` status note. The first prompt carries that note to Claude, or, in the parent folder, the list of repos and the absolute-cd rule. Git status and recent commits are not sent: Claude Code sends them itself. | Wrong cwd and npm-vs-pnpm mix-ups in 15+ sessions; "where did we leave off?" (5+ times) |
| `guard`: loss | Before a command destroys work, measures what would go and asks you with the list. Covers `git reset --hard`, a `git checkout`, `restore` or forced `switch` that overwrites changes, `git clean`, a forced push, and a recursive delete (`rm -rf`, `Remove-Item -Recurse`, `rd /s`), in both shells. Git does the measuring with calls that only read: `git status --porcelain`, `git clean -n` and `git log`. No loss, no question: a reset in a clean tree, or a delete of files a commit still holds, runs as normal. A delete of a folder with `.git` in it names the whole repository. Not measured: a delete outside a repo, a path built from a variable, and ignored files such as `node_modules`. Where a repo's `ask` rules cover the same command you answer twice, here and at the permission prompt. | The permission prompt shows the command, not what it destroys. The idea is Anthropic's Blast Radius sample, which hooks only the Bash tool and needs `bash`, `find` and `du` |
| `context-meter` | A band above the prompt that shows context fill in tokens against two quality marks: amber from 200k ("quality fading") and red from 350k ("dumb zone"). Each mark is the smaller of that count and a share of the window (35%, 50%), with one toast per mark and a shape (● ▲ ■) beside each zone name, so nothing depends on color alone. Beside the fill it shows each rate limit window the account reports (5 hour, 7 day) as a percent, amber from 75 and red from 90, with the reset time where the surface has room. The Handoff button or `/handoff` starts a handoff, never the mod itself: Claude writes a state doc to `.claude/handoff/`, the session runs `/clear` (or `/compact` where `/clear` is refused), and Claude reads the doc back and waits. | Long sessions that drifted into poor answers, cost, or compaction loops |
| `replay` | Records each Edit and Write that ran in a turn, and lets you step through them one diff at a time. After a turn with edits, one dim row above the prompt says how many there were, with a Replay button; the row goes when the next turn starts. The button or `/replay` opens a pane with the step, its file, its added and removed line counts, the diff as the engine's own diff view, and Prev, Next and Close. An Edit is drawn against the whole file, so the hunk carries its real line numbers. Where no surface places the pane, the band draws the step. It only watches: it never blocks, changes or delays an edit, a denied or failed edit is not a step, and nothing opens by itself. A step keeps 200 diff lines and a turn 100 steps. Edits made from the shell are not seen. | A long turn's edits read in order, one at a time. The idea is Anthropic's Replay Theater sample |
| `progress` | One row above the prompt while work is in progress, and no row otherwise. It shows the factory spec that is not done (`specs/<slug>`, its `stage:` and the checkboxes of its `tasks.md`), a bar with the count of the session's task list and the current task, and how many agents run. The Details button or `/progress` opens a pane with every task and every subagent or teammate: its name, model, state, running time, latest progress summary and a bar of its context fill. Each state has a mark (✓ ▸ ○ ● ✕), so nothing depends on color. The task list comes from the calls to `TodoWrite`, `TaskCreate` and `TaskUpdate` in the main loop; the agents from the engine's own list, read again when one starts or reports, at the end of a turn, and every 5 seconds while one runs. A finished task list and finished agents go when the next request starts. Where no surface places the pane, the band draws the list. It only watches. Not seen: a workflow's agents, which the engine's list leaves out, and the Desktop app's own task list. The spec is looked for under the session folder. | "What is it doing, and how far along is it?" during long turns and factory builds. The idea is the Savvy Progress mod, without its own report tools |

Rules are deliberately narrow: a deny names the fix, so the next try works.
A rule that only repeats what Claude Code already does or says is cut.
The mods are steering, not a security boundary; the permission rules in each
repo's `.claude/settings.json` and the OS sandbox are that.

## Load them in every session

Add the mod folders to `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of
`~/.claude/settings.json` (paths separated by `;` on Windows). The last path
loads the factory plugin (`../factory`) the same way:

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "Z:/github_projects/agents/mods/guard;Z:/github_projects/agents/mods/context-meter;Z:/github_projects/agents/mods/replay;Z:/github_projects/agents/mods/progress;Z:/github_projects/agents/factory",
    "CLAUDE_CODE_PLUGIN_DIR_WATCH": "1"
  }
}
```

`mods/guard` replaces five older folders (`shell-sense`, `package-gate`,
`secret-shield`, `repo-lock`, `session-context`). Take their paths out of the
list when you add it.

`CLAUDE_CODE_PLUGIN_DIR_WATCH=1` makes sessions that are already open, the
Desktop app's included, reload a mod when you save it. Without it, an edit
reaches new sessions only.

For one session only: `claude --plugin-dir mods/guard --plugin-dir mods/context-meter --plugin-dir mods/replay --plugin-dir mods/progress`.

## Work on them

Each mod is `.claude-plugin/plugin.json`, `hooks/hooks.json`, `hooks/register.tsx`
(the hooks, which pass `$` only to functions declared in that file), pure rule
modules beside it that the tests import, `tests/`, and `types/index.d.ts` (the
contract for its `$.state` values).

`guard` has one rule module per part. `syntax`, `packages`, `secrets`, `repo`,
`loss` and `notes` each have a test file of the same name in `guard/tests`, and
`band.test.tsx` covers the line above the prompt:

| File in `guard/hooks` | Holds |
| :- | :- |
| `register.tsx` | Every hook. One hook per shell tool runs the rules in order: syntax, secret read, env dump, git add and push, wrong package manager, then the install question and the loss question |
| `syntax.ts` | Shell mistakes: `bash()` and `powershell()` answer a deny or a note |
| `packages.ts` | The packages a command or a manifest edit would install |
| `secrets.ts` | Secret file names, shell reads, env dumps, the git add and push checks, redaction |
| `repo.ts` | The lockfile list, package manager calls, the wrong-manager verdict |
| `loss.ts` | The destructive calls in a command, how to read git's answers about them, and the question's text |
| `notes.ts` | The first-prompt notes: newest spec, not a repo |
| `shell.ts` | The shell tokenizer that `packages.ts`, `secrets.ts`, `repo.ts` and `loss.ts` share (one copy) |

A guard hook fails closed. If one throws or runs out of time, its `.catch`
refuses a command that names a secret, looks like an install or looks
destructive, and a manifest edit, and lets the rest run.

```bash
claude plugin validate mods/<name>    # what the engine would load or refuse
claude plugin test mods/<name>        # runs tests/*.test.ts against the engine
```

Type-check: run `/plugin-types mods/.types` in Claude Code once per Claude Code
update (it writes the API declarations, gitignored), then `tsc -p mods`.

Things that cost a debugging round:

- The Desktop Code tab draws no `$.ui.status` lines. Use an `AbovePrompt` band
  (`ui.render`) for anything that must stay on screen there.
- The engine heads each `$.ui.toast` with the plugin's name; don't add it again.
- `'Svg' in $.ui.resolve(e)` is true on the terminal too. Branch on `e.surface`.
- Never name a local `h` (the JSX factory) or `next` inside a hook (the engine
  refuses a shadowed continuation at load).
- A `types/index.d.ts` contract exports types and nothing else: an `export {}`
  makes the validator skip the file, and every atom then reads "not declared".
  `tsc -p mods` reads these files through the `*/types` include.
- `$.prompt.submit` is refused inside a `command.run` hook (it would wait on the
  turn the hook holds). Submit from `$.clock.after(0, ...)` instead.
