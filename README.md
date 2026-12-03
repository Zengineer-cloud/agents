# agents — a clean starting point for agentic development

A small, language-neutral scaffold you copy into a repo so coding agents start
with sensible guardrails. It is Claude Code–native, with `AGENTS.md` as the
cross-tool contract that Cursor, Codex, Copilot, and others read too.

It is deliberately small. It leans on Claude Code's built-in controls where they
exist (permission rules, auto mode, the OS sandbox), and adds one hook for the
part that has to be project-specific: running your formatter and your tests,
the same ones in each session and in CI.

## What's in the box

```
scaffold/                 ← copy this into your repo
├── AGENTS.md             project facts, commands, conventions, security (fill in)
├── CLAUDE.md             imports AGENTS.md, plus a few Claude-specific notes
├── REVIEW.md             what code review reports and skips (managed Code Review, factory)
├── .gitignore            lines to add to yours
├── .github/workflows/
│   └── checks.yml        runs the verify commands on every pull request
└── .claude/
    ├── settings.json     permission rules, sandbox, and hook wiring
    └── hooks/
        ├── checks.mjs    formatter after edits, tests per task and before Claude finishes, CI mode
        ├── checks.json   the commands it runs (empty until you fill it in)
        └── crap.mjs      optional: fails changed functions that are complex and untested
providers.md              notes for Cursor / Copilot / Codex / Antigravity / Gemini CLI / Devin
mods/                     user-level Claude Code mods (see mods/README.md)
factory/                  plugin: spec → build → review → ship, with gates (see factory/README.md)
tests/                    node --test "tests/*.test.mjs": the hook, the scaffold rules, the mods
```

## Setup

### 1. Copy the scaffold into your repo

```bash
cp -r /path/to/agents/scaffold/. /path/to/your-repo/
```

The trailing `/.` copies the contents, including the dot-directories. If the repo
already has a `.gitignore`, `AGENTS.md`, or `CLAUDE.md`, merge those by hand
instead of overwriting them. Node on `PATH` is the only requirement.

### 2. Fill in AGENTS.md

Replace each `<!-- placeholder -->` with the project's name, real commands, and
the facts an agent can't see in the code, and delete the sections you don't
need. Leave out what the repo already shows, such as the stack or where files
live: current models find it, and extra instructions pull them off track.
Under **Language notes**, keep the blocks for the languages the repo uses
(Python, Java, TypeScript) and delete the rest. **Conventions** and **Tests** hold only the habits agents still get
wrong without a reminder: padding a change, hiding errors, and writing tests that
prove nothing. Cut a line once your model follows it unprompted.

### 3. Tell the checks hook what to run

Edit `.claude/hooks/checks.json`. All three lists are empty by default, which
turns the hook off.

```json
{
  "format": {
    "py": "ruff format {file}",
    "ts,tsx,js": "npx --no-install prettier --write {file}"
  },
  "task": ["pytest -q --testmon"],
  "verify": ["pytest -q"]
}
```

- `format` maps file extensions to a command that runs after Claude edits a file
  of that type. `{file}` is the edited file's path, already quoted. If the command
  fails, its output goes back to Claude to fix.
- `task` commands run when Claude marks a task complete, if it edited files since
  the last passing run. Use a fast, changed-only test command (`pytest --testmon`
  with the pytest-testmon plugin, `vitest run --changed`, `jest --onlyChanged`).
  If one fails, the task stays open and Claude gets the output.
- `verify` commands run when Claude finishes a turn in which it edited files.
  If one fails, Claude gets the output and keeps working. The hook blocks once
  per turn, so Claude can never loop on it, and it runs again at the end of the
  next turn until the commands pass.
- Commands run from the repo root. A command whose tool isn't installed is
  skipped. `CLAUDE_SKIP_CHECKS=1 claude` turns the hook off for a session.

#### Optional: a CRAP gate on changed functions

`crap.mjs` gives each function the branch changed a CRAP (Change Risk
Anti-Patterns) score: complexity² × (1 − coverage)³ + complexity. A simple,
tested function scores near its complexity. Complexity 10 with no tests scores
110. Over 30 the check fails, and Claude has to add tests that assert the
function's behavior or split it. Complexity 10 needs about 42% coverage to pass,
and complexity 15 needs about 60%. Over 30, no coverage is enough.

Complexity comes from [lizard](https://pypi.org/project/lizard/), which reads
most languages. Coverage comes from the LCOV file your test run writes. Add the
check to `verify`, after a test command that writes LCOV:

```json
"verify": ["pytest -q --cov --cov-report=lcov:coverage/lcov.info", "node .claude/hooks/crap.mjs"]
```

- Only functions with changed lines count, against the PR base in CI and
  `origin/HEAD` locally, so old code never fails a new change. Test files and
  the hooks in `.claude/` are skipped.
- Options: `--max 30`, `--lcov <file>`, `--base <ref>`, `--exclude <regex>`
  (repeatable), and `--lizard "python -m lizard"` when lizard isn't on `PATH`.
- Install lizard in the project's environment. Without it, the hook skips the
  check and CI fails it. The CI workflow fetches full history, so the check can
  find the base.
- A coverage run is slower than a plain test run, so keep it in `verify`, not
  `task`. Coverage can be gamed with tests that assert nothing. The Tests rules
  in `AGENTS.md` and the factory verifier look for those.

### 4. Allow your network hosts in the sandbox

`settings.json` turns on the OS sandbox (`sandbox.enabled`). On macOS, Linux,
and WSL2 it confines shell commands, and every process they start, to writes in
the project and to network hosts you allow. The secret paths denied in
`settings.json` apply inside it too. So a dependency that `npm test` runs can't
open `.env` or `~/.ssh`, even though the command itself was approved. On native
Windows the sandbox doesn't run, and commands run unsandboxed without an error.

The allowed hosts start empty. In auto mode, a sandboxed command that reaches an
unlisted host is refused, so add your package registries:

```json
"sandbox": {
  "enabled": true,
  "network": { "allowedDomains": ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org"] }
}
```

Add `"failIfUnavailable": true` if Claude Code must refuse to start where the
sandbox can't run. Don't add it to a repo that people open on native Windows.

### 5. Run the same checks in CI

`.github/workflows/checks.yml` runs `node .claude/hooks/checks.mjs ci` on every
pull request. That runs the `verify` list from `checks.json`, the same commands
the Stop hook runs, so every PR gets the same checks however its session was set
up. In CI a tool that isn't installed is a failure, so add your toolchain's setup
step before "Run checks". Make the job a required check on the main branch.
Then Auto-fix can send Claude back when it fails, and GitHub auto-merge can wait
for it.

### 6. Set up the cloud environment

A cloud session runs on its own machine from a fresh clone. It gets what you
committed and nothing else: no `.env`, no SSH keys, no user settings. In a
session with one repository, `.claude/settings.json` is part of the clone, so
the deny and ask rules and the checks hook apply there too.

The rest lives in the environment, not in the repo. Open the environment's
settings at claude.ai/code and fill in three rows
([docs](https://code.claude.com/docs/en/cloud-environments)):

- **Setup script**: the Install command from `AGENTS.md`, plus any toolchain
  the checks need. Its result is cached only when it finishes in about five
  minutes.
- **Network access**: a new environment starts at Limited, which reaches
  package registries, GitHub, and cloud SDKs. List every other host your tests
  or build call under **Allowed domains**, one per line.
- **Network secrets**: an API key the session needs while it runs. Anthropic's
  proxy adds the key to requests for the hosts you list, so the key itself
  stays outside the machine.

## How the guardrails work

| Layer | What it covers |
| :- | :- |
| `deny` rules | Secrets are never read or written: `.env*`, `.dev.vars*`, key files, `~/.ssh`, `~/.gnupg`, cloud credentials (AWS, GCP, Azure, Kubernetes), tool and registry credentials (GitHub CLI, Docker, npm, PyPI, RubyGems, `~/.git-credentials`, `~/.netrc`). `.env.example` stays usable. |
| File search | `settings.json` sets `CLAUDE_CODE_GLOB_NO_IGNORE=false`, so Claude's file search respects `.gitignore`. By default it also lists ignored files such as `node_modules` and build output. |
| `ask` rules | A person approves `git push`, `git reset --hard`, `git clean`, `gh pr merge`, CI workflow edits, shell downloads (`curl`, `wget`, `Invoke-WebRequest`, `Invoke-RestMethod`), and any command retried outside the sandbox. These prompt in every permission mode, including auto. |
| Web allowlist | `allow` holds `WebFetch(domain:...)` rules for vendor documentation hosts. Claude reads those without asking. A fetch from any other host prompts, and so does a redirect to another host. Add the docs hosts for your stack, for example `docs.python.org` or `nodejs.org`. List hosts the vendor writes, not hosts anyone can post to (`docs.github.com`, not `github.com`). |
| Built into Claude Code | Writes to `.claude/`, `.git/`, `.mcp.json`, and shell startup files are never auto-approved. `rm -rf` on the project, home, or root is always stopped. `settings.json` also disables bypass-permissions mode. |
| OS sandbox | On macOS, Linux, and WSL2, shell commands and every process they start can't read the denied secret paths, write outside the project, or reach hosts you haven't allowed. |
| Checks hook | Your formatter runs after each edit, task checks before a task closes, and verify commands before Claude finishes. Exit 2 sends Claude back to fix it. The optional CRAP gate fails a changed function that is complex and untested. |
| CI workflow | The same verify commands run on every pull request, whichever session opened it. |
| `AGENTS.md` | Conventions and intent. It shapes what agents try; it enforces nothing. |

The web allowlist is the only `allow` list: no command or edit is pre-approved.
Claude Code already runs read-only commands without asking, and saves your own
"don't ask again" choices to `.claude/settings.local.json`.

No permission mode is pinned either. Since v2.1.283, interactive terminal and
VS Code sessions start in auto mode, and `claude -p` starts in default mode. The
deny and ask rules hold in every mode, and they are checked before auto mode's
classifier sees the action.

### Tell auto mode what you trust

Auto mode trusts the current folder and its repo. A push to a separate deploy
repo, or a write to your staging bucket, can still stop and ask. To fix that,
describe your environment in plain English in `~/.claude/settings.json`. The
classifier ignores `autoMode` in a project's `.claude/settings.json`, so a repo
can't grant itself trust.

```json
{
  "autoMode": {
    "environment": [
      "$defaults",
      "Deploys go through github.com/EXAMPLE-ORG/deploy, which we own"
    ],
    "soft_deny": ["$defaults", "Never run database migrations outside the migrations CLI"]
  }
}
```

Keep `"$defaults"` in each list, or you replace the built-in rules.

### When to add a rule

Ask one question: if Claude got this wrong once, could you take it back? A bad
code change can be reverted, so leave it to the model and the checks. A secret
read into the transcript, discarded uncommitted work, or a pushed commit can't,
so those get a `deny` or `ask` rule. Then ask where the action happens. A rule
stops a command that names the file. Only the OS sandbox, or a machine without
the secret on it, stops a script that opens the file while it runs.

## Limits worth knowing

- **Shell rules match the command as written.** `Bash(git push *)` catches
  `git push origin main` but not `git -C . push`. The rules stop the usual form,
  not a determined workaround. For anything that must never happen, protect the
  branch on the remote.
- **Read rules don't see inside scripts.** They cover Claude's file tools and
  common shell readers such as `cat`. A script that opens a file itself is only
  stopped by the OS sandbox.
- **The web allowlist covers WebFetch only.** Web search can't be limited by
  host, and a download inside a script or `sh -c` gets past the `curl` rules.
  The sandbox's `network.allowedDomains` is the limit that holds for the shell.
  A trusted host can still serve text that tries to steer the agent, so the
  "data, not instructions" rule in `AGENTS.md` still applies.
- **The sandbox doesn't run on native Windows.** Use WSL2, a dev container, or
  a cloud session there if you need real isolation. A cloud session runs on its
  own machine with a fresh checkout, so secrets that aren't in git aren't there.
- **Project threads skip `settings.json`.** In a Claude Code Project (public
  beta), a thread starts with each repo's `CLAUDE.md`, and through it
  `AGENTS.md`, but not with the hooks, permission rules, or `env` in
  `.claude/settings.json`. The deny and ask rules and the checks hook don't
  run there, and threads work in auto mode. `CLAUDE.md` tells a thread to run
  the verify commands itself, but nothing enforces that. What holds is `AGENTS.md`, the
  cloud environment, and the CI workflow, so make that job a required check
  before you hand the repo to threads
  ([docs](https://code.claude.com/docs/en/claude-projects)).
- **`*.pem` and `*.key` are denied wholesale.** Delete those two lines from
  `settings.json` if your repo keeps non-secret files with those extensions.
- **A bare file name in a rule matches in every subfolder,** and a `Read` deny
  also blocks Edit and Write. `Read(*.lock)` would hide the lockfile that
  `AGENTS.md` tells agents to follow, and block the factory's
  `specs/<slug>/tests.lock`. Start a pattern with `/` to match from the
  project root only.

## User-level mods

`mods/` holds Claude Code mods that load into every session on the machine,
whatever repo it runs in, the Desktop Code tab included. They fix friction
that kept repeating across real sessions:

| Mod | In short |
| :- | :- |
| `guard` | One mod for tool calls. Denies shell commands that are certain to fail on Windows, asks before any package install, keeps secret files and token values out of shell reads and the transcript, denies dependency changes with the wrong package manager or from the wrong folder, and asks with a list of what would be lost before a reset, clean, forced push or recursive delete destroys work. Shows `repo · package manager · branch` and adds `/where`. |
| `context-meter` | A band above the prompt: context fill in tokens against two quality marks (amber from 200k, red from 350k), and the percent used of each rate limit window (5 hour, 7 day). A manual handoff on the Handoff button or `/handoff`: a state doc, `/clear`, the doc read back. |
| `replay` | Records the file edits of a turn and lets you step through them one diff at a time, from a Replay button above the prompt or `/replay`. It only watches. |
| `progress` | A row above the prompt while work is in progress: the factory stage, a bar for the task list, and the number of running agents. A pane, or `/progress`, lists each task and each agent with its model, state, time and context fill. It only watches. |

Setup, the full behaviour of each, and how to work on them:
[mods/README.md](mods/README.md).

## Software factory

`factory/` is a Claude Code plugin that takes one feature from your
description to production: `/factory:grill` interviews you about what you
expect, `/factory:spec` writes a testable spec (with backend and frontend
validation above low risk), `/factory:build` writes failing tests first and then the code,
`/factory:review` runs independent reviewers and refutes weak findings, and
`/factory:ship` opens the PR, checks CI and the preview, and records lessons.
Each acceptance criterion names the wrong build its test must reject. You
approve the spec and production. The merge scales with risk: a low-risk PR
may auto-merge on green checks when you say yes. You merge a medium or high
one after you read the PR, and a high one comes with the files to read first.
It builds on this
scaffold (AGENTS.md commands, the checks hook, the permission rules). Design,
setup and research: [factory/README.md](factory/README.md).

## Working on this repo

```bash
node --test "tests/*.test.mjs"
```

The tests exercise `checks.mjs`, enforce the scaffold's own rules (file size
limits, valid hook paths, rule syntax), and check that the mods' shared files
match. Each mod also has its own tests: `claude plugin test mods/<name>`.
Using another agent? See
[providers.md](providers.md).

Earlier versions (per-language standards skills, command-guard hooks, the
multi-provider scaffolds, the `/zenn` planning skill) live in git history.

## License

MIT. See [LICENSE](LICENSE).
