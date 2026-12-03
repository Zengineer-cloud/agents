#!/usr/bin/env node
// CRAP (Change Risk Anti-Patterns) score for the functions this branch changed:
//
//   CRAP = complexity^2 * (1 - coverage)^3 + complexity
//
// Complexity comes from lizard (https://pypi.org/project/lizard/), coverage from the
// LCOV file your test run writes. Only functions with changed lines are scored, so
// old code never fails a new change. Run it after the tests, from checks.json:
//
//   "verify": ["npm test -- --coverage", "node .claude/hooks/crap.mjs"]
//
// Options: --lcov <file> (default coverage/lcov.info, lcov.info, coverage.lcov), --max <n>
// (default 30), --base <ref> (default: the PR base in GitHub Actions, then
// origin/HEAD, origin/main, main), --exclude <regex> (repeatable; test files and
// .claude/ are already left out), --lizard "<command>" (default lizard; e.g.
// "python -m lizard").
//
// Exit 0 = every changed function is at or under --max. Exit 1 = one is over, or
// there is no LCOV file. Exit 127 = lizard isn't installed: checks.mjs skips the
// command in a hook and fails it in CI.
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const opts = { lcov: [], max: "30", base: "", exclude: [], lizard: "lizard" };
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i].replace(/^--/, "");
  const value = process.argv[i + 1] ?? "";
  if (!(key in opts)) fail(`crap.mjs: unknown option --${key}`);
  if (Array.isArray(opts[key])) opts[key].push(value);
  else opts[key] = value;
}
const max = Number(opts.max);
const TESTS = /(^|\/)(tests?|__tests__|spec)\/|[._-](test|spec)\.[^/]+$|(^|\/)test_[^/]+$|Tests?\.[^/.]+$/;
// .claude/ holds these hooks: the PR that adds the scaffold must not fail on them.
const excludes = [TESTS, /^\.claude\//, ...opts.exclude.map((p) => new RegExp(p))];

function fail(msg, code = 1) {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
}
const git = (...args) => {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
  return r.status === 0 ? r.stdout : null;
};

let root = process.cwd(); // git() runs here until the repo root is known
root = (git("rev-parse", "--show-toplevel") ?? "").trim();
if (!root) fail("crap.mjs: not in a git repository, so changed functions are unknown.", 0);

// ── Changed lines: base branch to working tree, plus untracked files ─────────────
const prBase = process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : "";
const symbolic = (git("symbolic-ref", "-q", "refs/remotes/origin/HEAD") ?? "").trim();
const candidates = [opts.base, prBase, symbolic, "origin/main", "main"].filter(Boolean);
const base = candidates.map((ref) => (git("merge-base", ref, "HEAD") ?? "").trim()).find(Boolean) || "HEAD";

const changed = new Map(); // repo-relative path -> Set of new line numbers, or "all"
let file = null;
const diff = git("-c", "core.quotePath=false", "diff", "-U0", "--no-color", "--no-ext-diff", base, "--");
for (const line of (diff ?? "").split("\n")) {
  if (line.startsWith("+++ ")) {
    file = line === "+++ /dev/null" ? null : line.slice(6);
    if (file && !changed.has(file)) changed.set(file, new Set());
  } else if (file && line.startsWith("@@")) {
    const [, start, count = "1"] = line.match(/\+(\d+)(?:,(\d+))?/) ?? [];
    const n = Number(count);
    for (let l = Number(start); l < Number(start) + Math.max(n, 1); l++) changed.get(file).add(l);
  }
}
for (const f of (git("ls-files", "--others", "--exclude-standard") ?? "").split("\n").filter(Boolean))
  changed.set(f, "all");

const files = [...changed.keys()].filter((f) => existsSync(resolve(root, f)) && !excludes.some((re) => re.test(f)));
if (!files.length) process.exit(0);

// ── Complexity per function, from lizard ─────────────────────────────────────────
const [cmd, ...pre] = opts.lizard.split(/\s+/).filter(Boolean);
const liz = spawnSync(cmd, [...pre, "--csv", "-i", "-1", ...files], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
const lizOut = `${liz.stdout || ""}${liz.stderr || ""}`;
if (liz.error || /No module named lizard/.test(lizOut))
  fail("lizard is not installed. Install it in the project's environment: https://pypi.org/project/lizard/", 127);
if (liz.status !== 0) fail(`lizard failed:\n${lizOut.trim()}`);

// lizard --csv: NLOC,CCN,token,PARAM,length,"location","file","function","long_name",start,end
const csvRow = (text) => [...text.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)].map((m) => m[1].replace(/^"|"$/g, "").replaceAll('""', '"'));
const functions = liz.stdout
  .split(/\r?\n/)
  .filter((l) => /^\d/.test(l))
  .map(csvRow)
  .map((c) => ({ ccn: Number(c[1]), file: relative(root, resolve(root, c[6])).replaceAll("\\", "/"), name: c[7], start: Number(c[9]), end: Number(c[10]) }))
  .filter((f) => {
    if (!files.includes(f.file)) return false;
    const lines = changed.get(f.file);
    if (lines === "all") return true;
    for (let l = f.start; l <= f.end; l++) if (lines?.has(l)) return true;
    return false;
  });
if (!functions.length) process.exit(0);

// ── Coverage per function, from LCOV ─────────────────────────────────────────────
const lcovPath = [...opts.lcov, "coverage/lcov.info", "lcov.info", "coverage.lcov"].map((p) => resolve(root, p)).find(existsSync);
if (!lcovPath) fail("crap.mjs: no LCOV file. Run the tests with coverage in LCOV format first, or pass --lcov <file>.");
const coverage = new Map(); // repo-relative path -> { lines: Map, branches: [] }
let record = null;
for (const line of readFileSync(lcovPath, "utf8").split(/\r?\n/)) {
  const [tag, rest = ""] = line.split(/:(.*)/s);
  if (tag === "SF") {
    const abs = isAbsolute(rest) ? rest : [resolve(root, rest), resolve(dirname(lcovPath), rest)].find(existsSync) ?? resolve(root, rest);
    record = { lines: new Map(), branches: [] };
    coverage.set(relative(root, abs).replaceAll("\\", "/"), record);
  } else if (record && tag === "DA") {
    const [n, count] = rest.split(",");
    record.lines.set(Number(n), Number(count));
  } else if (record && tag === "BRDA") {
    const parts = rest.split(",");
    record.branches.push({ line: Number(parts[0]), hit: parts[3] !== "-" && Number(parts[3]) > 0 });
  } else if (tag === "end_of_record") record = null;
}

const key = (f) => (process.platform === "win32" ? f.toLowerCase() : f);
const byKey = new Map([...coverage].map(([f, r]) => [key(f), r]));
const scored = functions.map((f) => {
  const rec = byKey.get(key(f.file));
  const inRange = (l) => l >= f.start && l <= f.end;
  const branches = rec?.branches.filter((b) => inRange(b.line)) ?? [];
  const lines = [...(rec?.lines ?? [])].filter(([l]) => inRange(l));
  const [hit, total, kind] = branches.length
    ? [branches.filter((b) => b.hit).length, branches.length, "branches"]
    : [lines.filter(([, c]) => c > 0).length, lines.length, "lines"];
  const cov = total ? hit / total : 0;
  return { ...f, cov, kind: rec ? kind : "not in coverage", crap: f.ccn ** 2 * (1 - cov) ** 3 + f.ccn };
});

const over = scored.filter((f) => f.crap > max).sort((a, b) => b.crap - a.crap);
if (!over.length) process.exit(0);
const rows = over.map(
  (f) => `  ${f.file}:${f.start} ${f.name}  complexity ${f.ccn}  coverage ${Math.round(f.cov * 100)}% (${f.kind})  CRAP ${f.crap.toFixed(1)}`,
);
fail(
  `CRAP over ${max} in functions this branch changed. For each one, add tests that assert ` +
    `its behavior, or split it so each part is simpler. Don't add tests that only run the code.\n${rows.join("\n")}`,
);
