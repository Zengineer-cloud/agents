# factory

A Claude Code plugin that runs one feature at a time through a small software
factory: you explain what you want, agents write the spec, build it test-first,
review it, and ship it. A person decides at every gate.

```
 you ──► /factory:spec ──► /factory:build ──► /factory:review ──► /factory:ship ──► live
          │ interview        │ test-author       │ 5 lenses          │ PR + CI
          │ spec-critic      │ red-green-refactor│ refute each       │ preview + smoke
          ▼                  │ verifier          ▼ finding           ▼ lessons
       GATE: approve      GATE: verifier PASS  GATE: accept     GATE: merge, prod
```

Before the spec, `/factory:grill` interviews you about what you expect, one
question at a time, and writes `expectations.md`. You may skip it, and at low
risk it is not offered.

Every stage reads and writes `specs/<slug>/` in the target repo:

| File | Written by | Holds |
| :- | :- | :- |
| `expectations.md` | grill | your answers: settled, ruled out, still open |
| `requirements.md` | spec | problem, goals, non-goals, EARS acceptance criteria (AC-n) |
| `plan.md` | spec | design, interfaces, files, AC-to-test table, backend and frontend validation, risks, deploy |
| `tasks.md` | spec, build | ordered tasks, one commit each, `[P]` when parallel-safe |
| `status.md` | every stage | `stage:`, branch, PR, preview, decisions, log, lessons |

`status.md` is the handoff: a fresh session reads it and continues. The
`guard` mod already shows the newest one on the first prompt of a session.

## What is in the plugin

| Part | Kind | Job |
| :- | :- | :- |
| `factory` | skill | entry point: lists specs and their stage, routes to the next stage |
| `grill` | skill | optional stage 0: one question at a time, each with a recommended answer, until your expectations are settled |
| `spec` | skill | interview, write the four files, critique, ask for approval |
| `build` | skill | branch, acceptance tests first, red-green-refactor per task, one task per commit, independent verify |
| `review` | skill | run the review workflow, fix confirmed findings, re-verify |
| `ship` | skill | push, PR, CI, preview and smoke check, hand over merge and prod, lessons |
| `spec-critic` | agent | read-only check of a spec for untestable, vague or missing parts |
| `test-author` | agent | writes the failing acceptance tests from the ACs only |
| `verifier` | agent | read-only: runs the checks, maps each AC to evidence, finds weakened tests |
| `factory-review` | workflow | five read-only review lenses, then one skeptic per location, which marks each finding confirmed, refuted or inconclusive, and its proof ran, traced or argued |
| `test-lock` | hook | asks the user before an edit to a locked acceptance test (`specs/<slug>/tests.lock`) during build, review and ship |
| `evals/` | plugin evals | cases that check the stage skills behave: quick fixes skip the factory, grill asks one question at a time, spec stops at the gate, build refuses an unapproved spec, review confirms seeded defects and not the baits |

## Design choices

- **The spec is the contract.** Acceptance criteria in EARS form, each mapped
  to a test before code exists. Code and spec never drift: the spec changes
  first.
- **Expectations before the spec.** The grill stage asks one question at a
  time, in dependency order, and gives a recommended answer with each. The
  spec must carry every settled answer, and the spec-critic checks that.
- **Test-first at two levels.** The test-author writes the acceptance tests
  from the spec and they are locked. The builder then works each task
  red-green-refactor with its own unit tests, and runs the feature for real
  before the commit.
- **Validation scales with risk.** At low risk the AC tests plus lint,
  typecheck and build are enough, and the grill stage is not offered. At
  medium and high risk the plan lists checks beyond the AC tests, by surface.
  Backend: input rejection, auth, contract, real-database integration,
  migration, timeouts, retries. Frontend: tests by role and label, one e2e
  flow in a browser, empty, loading and error states, keyboard and
  accessibility, viewports, a clean console. The verifier runs each line.
- **Makers never grade their own work.** One agent writes the tests, the main
  session writes the code, a third agent verifies, and review findings must
  survive a skeptic. This is the main defense against reward hacking. The
  judges (spec-critic, verifier) run on `fable`, the builders on the session
  model. Set `model: inherit` in their frontmatter to change that.
- **Small, green steps.** One task per commit, checks after every edit (the
  scaffold's `checks.mjs`), so a bad step is cheap to undo.
- **Files over memory.** All state lives in `specs/<slug>/` and git, so a
  session can end at any point and another can resume.
- **People own the irreversible steps.** Spec approval, merge, and production
  deploy. Push asks once per feature. The plugin's one hook guards the
  acceptance tests; everything else comes from the scaffold's permission
  rules and the user-level mods.
- **Review scales to risk.** Each spec states low, medium or high risk. Low
  gets `/code-review medium`; medium and high get the review workflow; high
  also gets `/security-review` and a list of files for the user to read.
  Risk also sets the merge: a low-risk PR may auto-merge on green checks when
  the user says yes. The user merges a medium or high one after reading the
  PR. No second reviewer is asked for: the factory fits one developer.
  The target repo's `REVIEW.md` sets what every review reports and skips.
- **One set of rules.** The rules against filler, hidden failures, silenced
  checkers and tests that prove nothing live in the target repo's AGENTS.md
  (Conventions, Tests, Language notes). The builder, the test-author, the
  verifier and the review lenses point there and add only what their role
  needs. `REVIEW.md` repeats the ones a review must apply, because the
  managed Code Review's docs name `CLAUDE.md` and `REVIEW.md`, not
  `AGENTS.md`.

## Requirements in the target repo

1. The scaffold (`../scaffold`) copied in, with AGENTS.md commands filled in
   and `.claude/hooks/checks.json` set up.
2. A **Deploy** line in AGENTS.md (preview, production, smoke check), or the
   ship stage asks for one and adds it.
3. `gh` signed in, for the PR and CI steps.

## Load it

Add the folder to `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json`, next
to the mods (see `../mods/README.md`):

```
...;Z:/github_projects/agents/factory
```

Or for one session: `claude --plugin-dir Z:/github_projects/agents/factory`.

## Work on it

```bash
claude plugin validate factory
```

```bash
node --test tests/factory.test.mjs
```

The behavior evals call the model and cost money. The CI workflow
(`.github/workflows/evals.yml`) is in place but off: it runs only when started
by hand, capped at 10 USD a run. To turn it on, add an `ANTHROPIC_API_KEY`
repository secret and uncomment its `pull_request` and `schedule` triggers.
Then it runs on every pull request that changes the plugin, and once a week to
catch model drift. Without the secret the job is skipped. To run
them locally, from the `factory` folder (`--scaffold` builds the fixture repos
some cases start from):

```bash
claude plugin eval . --scaffold --runs 3 --max-cost-usd 5
```

When a factory run goes wrong in a real repo, add a case for it here.

The research behind the design, and the Claude Code features still to adopt,
are in `docs/research.md`.
