import type { On } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import { MARK, MENTIONS_SECRET, addsMark, envDump, gitSteps, isSecretFile, pushedSecrets, redact, shellRead, untrackedSecrets } from '../hooks/secrets'

// Values are built at run time so no secret-looking literal sits in the repo.
const filler = (seed: string, n: number) => seed.repeat(Math.ceil(n / seed.length)).slice(0, n)

describe('secret files', () => {
  test('names that hold secrets', () => {
    for (const f of ['.env', '.env.local', 'Z:/repo/.dev.vars', 'tokens.json', 'key.pem', 'id_ed25519', 'credentials.json'])
      expect(isSecretFile(f)).toBe(true)
  })
  test('templates and ordinary files pass', () => {
    for (const f of ['.env.example', '.dev.vars.example', '.env.template', 'id_ed25519.pub', 'package.json', 'env.d.ts'])
      expect(isSecretFile(f)).toBe(false)
  })
})

describe('shell reads', () => {
  test('readers of secret files are caught', () => {
    expect(shellRead('head -c 400 stream-overlay/tokens.json')).toBe('stream-overlay/tokens.json')
    expect(shellRead('cd /z/x && cat .dev.vars')).toBe('.dev.vars')
    expect(shellRead('Get-Content .env.local')).toBe('.env.local')
    expect(shellRead('git show HEAD:.env')).toBe('.env')
    expect(shellRead('wrangler secret bulk < .dev.vars')).toBe('.dev.vars')
    expect(shellRead(`node -e "console.log(require('fs').readFileSync('.env','utf8'))"`)).toBe('.env')
  })
  test('commands that only mention a secret file pass', () => {
    expect(shellRead('grep -n ".env" .gitignore')).toBeUndefined()
    expect(shellRead('ls -la .env')).toBeUndefined()
    expect(shellRead('echo ".dev.vars" >> .gitignore')).toBeUndefined()
    expect(shellRead('cat .env.example')).toBeUndefined()
    expect(shellRead('Test-Path .env')).toBeUndefined()
  })
  test('grep inside a secret file is caught', () => {
    expect(shellRead('grep SANITY .env')).toBe('.env')
  })
  test('wrapped, nested and globbed reads are caught', () => {
    for (const command of [
      'cat .en*',
      'cat .env?local',
      'head *.pem',
      'echo $(cat .env)',
      'echo "$(cat .env)"',
      "bash -c 'cat .env'",
      'powershell -c Get-Content .env',
      '$c = Get-Content .env',
      'time cat .env',
      'diff .env .env.example',
      "[IO.File]::ReadAllText('.env')",
      'cat ${HOME}/.env',
    ])
      expect(shellRead(command)).toBeTruthy()
  })
  test('a property named env is not a .env file', () => {
    for (const command of [
      // The command that was denied: `.env` read off the parsed settings object.
      `node -e "console.log(JSON.parse(require('fs').readFileSync(process.env.USERPROFILE+'/.claude/settings.json','utf8')).env)"`,
      `node -e "console.log(require('fs').readFileSync(process.env.USERPROFILE + '/notes.txt', 'utf8'))"`,
      `node -e "const all = process.env; require('fs').readFileSync('notes.txt')"`,
      `node -e "console.log(import.meta.env.MODE, cfg?.env, list[0].env, require('fs').readFileSync('a.txt','utf8'))"`,
      `python -c "import os; print(open(os.environ['HOME'] + '/notes.txt').read())"`,
      'Get-Content "$env:USERPROFILE\\notes.txt"',
      'cat $env:TEMP/notes.txt',
    ])
      expect(shellRead(command)).toBeUndefined()
  })
  test('a real read beside a property named env is still caught', () => {
    expect(shellRead(`node -e "console.log(process.env.HOME, require('fs').readFileSync('.env','utf8'))"`)).toBe('.env')
    expect(shellRead('node -e "require(\'fs\').readFileSync(`${process.env.HOME}/.env.local`)"')).toBe('/.env.local')
    expect(shellRead('cat .env')).toBe('.env')
    expect(shellRead('type .env')).toBe('.env')
    expect(shellRead('Get-Content .env.local')).toBe('.env.local')
  })
  test('the fail-closed fallback does not read a property named env as a secret', () => {
    for (const command of ['node -e "console.log(process.env.USERPROFILE)"', 'node -p process.env', 'echo import.meta.env.MODE', 'Write-Output $env:USERPROFILE'])
      expect(MENTIONS_SECRET.test(command)).toBe(false)
    for (const command of ['cat .env', 'Get-Content .env.local', 'type config/.env', 'Get-ChildItem Env:', 'printenv'])
      expect(MENTIONS_SECRET.test(command)).toBe(true)
  })
  test('heredoc bodies are data', () => {
    expect(shellRead("cat > notes.md <<'EOF'\ncat .env is blocked here\nEOF")).toBeUndefined()
    expect(shellRead("cat > notes.md <<'EOF'\nDon't share it.\nEOF\ncat .env")).toBe('.env')
  })
  test('globs that also match everyday files pass', () => {
    for (const command of ['cat *.json', 'grep -n token *', 'cat .*', 'ls .env*', 'cat .env.exam*'])
      expect(shellRead(command)).toBeUndefined()
  })
  test('full environment dumps', () => {
    expect(envDump('printenv')).toBe(true)
    expect(envDump('Get-ChildItem Env:')).toBe(true)
    expect(envDump('printenv PATH')).toBe(false)
    expect(envDump('$env:PATH')).toBe(false)
  })
})

describe('git add and git push', () => {
  test('finds the commands that stage every file or push', () => {
    expect(gitSteps('git add -A')).toEqual({ stagesAll: true, pushes: false })
    expect(gitSteps('cd /z/r && git add . && git commit -m wip && git push')).toEqual({ stagesAll: true, pushes: true })
    expect(gitSteps('git add --all; git status')).toEqual({ stagesAll: true, pushes: false })
    expect(gitSteps('git push -u origin main')).toEqual({ stagesAll: false, pushes: true })
  })
  test('staging files by name, and other git commands, are not checked', () => {
    for (const command of [
      'git add src/a.ts README.md',
      'git add -u', // tracked files only: no untracked file is staged
      'git status',
      'git commit -m "git push later"',
      'echo git add -A',
      "cat > notes.md <<'EOF'\ngit push\nEOF",
    ])
      expect(gitSteps(command)).toEqual({ stagesAll: false, pushes: false })
  })
  test('untracked secret files are picked out of git status', () => {
    const status = ' M src/a.ts\n?? .env\n?? notes.md\n?? keys/server.pem\n?? .env.example\nA  tokens.json\n'
    expect(untrackedSecrets(status)).toEqual(['.env', 'keys/server.pem'])
    expect(untrackedSecrets(' M src/a.ts\n?? notes.md\n')).toEqual([])
  })
  test('secret files are picked out of the commits to push, each once', () => {
    expect(pushedSecrets('src/a.ts\n.dev.vars\n\nREADME.md\n.dev.vars\nconfig/tokens.json\n')).toEqual(['.dev.vars', 'config/tokens.json'])
    expect(pushedSecrets('src/a.ts\n.env.example\n')).toEqual([])
  })
  test('the fail-closed fallback covers git add and git push', () => {
    expect(MENTIONS_SECRET.test('git add -A')).toBe(true)
    expect(MENTIONS_SECRET.test('git  push origin main')).toBe(true)
    expect(MENTIONS_SECRET.test('git status')).toBe(false)
  })
})

describe('redaction', () => {
  test('token shapes with no key name beside them', () => {
    const bearer = filler('aB3dE5fG7h', 40)
    const slack = ['xox', 'b-'].join('') + filler('1234567890', 24)
    const aws = ['AK', 'IA'].join('') + filler('Q2W3E4R5T6', 16)
    const jwt = [`eyJ${filler('hbGciOiJI', 20)}`, `eyJ${filler('zdWIiOiIx', 20)}`, filler('SflKxwRJ_-', 24)].join('.')
    for (const [line, value] of [
      [`> Authorization: Bearer ${bearer}`, bearer],
      [`curl -H "authorization: token ${bearer}" https://example.com`, bearer],
      [`posted with ${slack} to #general`, slack],
      [`[default] id ${aws} in us-east-1`, aws],
      [`cookie session=${jwt}; Path=/`, jwt],
    ]) {
      const r = redact(line)
      expect(r.count).toBe(1)
      expect(r.text).not.toContain(value)
    }
    // The header name stays, so the reader knows what was hidden.
    expect(redact(`Authorization: Bearer ${bearer}`).text).toBe(`Authorization: Bearer ${MARK}`)
  })
  test('text that only looks like those shapes stays readable', () => {
    for (const line of ['Authorization: Bearer <token>', 'the xoxo sign-off', 'AKIA is the AWS key id prefix', 'eyJ starts a JWT header'])
      expect(redact(line).text).toBe(line)
  })
  test('env lines keep the name and hide the value', () => {
    const v = filler('Q9w8E7r6T5', 32)
    const r = redact(`TURNSTILE_SECRET_KEY=${v}\nPUBLIC_SITE_URL=https://example.com`)
    expect(r.count).toBe(1)
    expect(r.text).toContain('TURNSTILE_SECRET_KEY=[redacted by guard]')
    expect(r.text).not.toContain(v)
  })
  test('JSON and XML token fields', () => {
    const v = filler('k3j4h5g6f7', 30)
    expect(redact(`{"accessToken": "${v}", "expiresIn": 14400}`).text).not.toContain(v)
    // The Desktop app's config.json: a namespaced key.
    const desktop = redact(`"oauth:tokenCache": "${v}",`)
    expect(desktop.count).toBe(1)
    expect(desktop.text).toContain('"oauth:tokenCache": "')
    expect(desktop.text).not.toContain(v)
    expect(redact(`<writeToken>${'sk' + filler('Ab12', 80)}</writeToken>`).count).toBeGreaterThan(0)
  })
  test('raw token shapes', () => {
    const sanity = 'sk' + filler('Zx9Yw8Vu7', 90)
    const gh = 'ghp_' + filler('aB3dE5', 36)
    const r = redact(`token ${sanity} and ${gh}`)
    expect(r.text).not.toContain(sanity)
    expect(r.text).not.toContain(gh)
  })
  test('placeholders, public keys and base64 data stay', () => {
    expect(redact('SANITY_API_TOKEN=your-token-here').count).toBe(0)
    expect(redact('API_KEY=EXAMPLE_API_KEY').count).toBe(0)
    expect(redact('PUBLIC_CF_BEACON_TOKEN=' + filler('ab12', 32)).count).toBe(0)
    expect(redact('data:image/png;base64,iVBOR/' + 'sk' + filler('Ab12', 90)).count).toBe(0)
  })
  test('env values with spaces, ; or a placeholder-like word inside are hidden whole', () => {
    const phrase = ['correct', 'horse', 'battery', 'staple'].join(' ')
    for (const line of [
      `PASSWORD=${phrase}`,
      `PASSWORD="${phrase}"`,
      `export DB_PASSWORD='${phrase}'`,
      `ADMIN_TOKEN = ${phrase}`,
    ]) {
      const r = redact(line)
      expect(r.text).not.toContain('horse')
      expect(r.count).toBe(1)
    }
    expect(redact(`DB_PASSWORD=Con${'test'}2024x`).text).not.toContain('2024')
    expect(redact(`SECRET_KEY=ab;${filler('cdefgh12', 20)}`).text).not.toContain('cdefgh')
  })
  test('placeholder words still count when they stand alone', () => {
    expect(redact('API_TOKEN=test-token-value').count).toBe(0)
    expect(redact('DB_PASSWORD="change me later"').count).toBe(1)
    expect(redact('DB_PASSWORD="changeme"').count).toBe(0)
  })
  test('UI strings and code with spaces stay readable', () => {
    for (const line of [
      'passwordLabel: "Enter your password"',
      'const token = await getToken()',
      'API_KEY = os.getenv("API_KEY")',
    ])
      expect(redact(line).text).toBe(line)
  })
  test('code that names a secret stays readable', () => {
    for (const line of [
      'const apiKey = process.env.API_KEY',
      'accessToken: response.data.token,',
      'token = getToken()',
      'secret = os.environ["APP_SECRET"]',
      'password: this.hashedPassword!',
    ])
      expect(redact(line).text).toBe(line)
  })
  test('TypeScript that names a secret stays readable', () => {
    for (const line of [
      'export async function hashIp(ip: string, day: string, secret: string): Promise<string> {',
      'async function isReplay(kv: KVNamespace, token: string): Promise<boolean> {',
      'function sign(secret: Uint8Array<ArrayBuffer>, apiKey: readonly string[]) {',
      '        max_tokens: MAX_RESPONSE_TOKENS,',
      'verify(token: turnstileToken)',
      'const SECRET_KEY = `[A-Za-z0-9_]{0,64}(?:${KEYWORDS})`',
      'const MENTIONS_SECRET = /\\.env\\b|tokens?\\.json/i',
    ])
      expect(redact(line).text).toBe(line)
  })
  test('values shaped like code are still hidden when quoted or carrying digits', () => {
    const shouty = ['MY', 'SUPER', 'SECRET', 'PASSPHRASE'].join('_')
    expect(redact(`password: "${shouty}"`).text).not.toContain(shouty)
    expect(redact(`password: '${shouty}'`).text).not.toContain(shouty)
    expect(redact(`APP_PASSWORD=${shouty}`).text).not.toContain(shouty)
    const typeLike = 'string' + filler('9Xk2', 24)
    expect(redact(`token: ${typeLike}`).text).not.toContain(typeLike)
    const constLike = 'MAX_' + filler('A7B', 21)
    expect(redact(`max_tokens: ${constLike}`).text).not.toContain(constLike)
  })
  test('values next to code-like ones are still hidden', () => {
    const dotted = `${filler('MTk4NjI', 24)}.${filler('Cl2FMQ', 6)}.${filler('ZnCjm1X', 27)}`
    expect(redact(`DISCORD_TOKEN=${dotted}`).text).not.toContain(dotted)
    const v = filler('Q9w8E7r6T5', 32)
    expect(redact(`const apiKey = "${v}"`).text).not.toContain(v)
  })
})

describe('redaction cost', () => {
  const dashes = '-'.repeat(5)
  const pem = (kind: string, body: string) =>
    `${dashes}BEGIN ${kind}PRIVATE KEY${dashes}\n${body}\n${dashes}END ${kind}PRIVATE KEY${dashes}`

  test('private key blocks are hidden, legacy headers included', () => {
    const body = filler('MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 256)
    expect(redact(pem('', body)).text).not.toContain(body)
    const legacy = `Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${filler('9F8E7D', 32)}\n\n${body}`
    expect(redact(pem('RSA ', legacy)).text).not.toContain(body)
  })
  test('a stray BEGIN does not stop the next key from being hidden', () => {
    const body = filler('MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 256)
    const r = redact(`${dashes}BEGIN PRIVATE KEY${dashes}\ncut off\n${pem('EC ', body)}`)
    expect(r.text).not.toContain(body)
  })
  test('stays linear on input built to backtrack', () => {
    const n = 64000 // about 313 KB each; the unbounded rules took 12 s on one of these
    const word = 'token'.repeat(n)
    const begin = `${dashes}BEGIN PRIVATE KEY${dashes}\n`
    for (const input of [word, `"${word}`, `<${word}`, begin.repeat(n / 6)]) {
      const start = performance.now()
      redact(input)
      expect(performance.now() - start).toBeLessThan(500)
    }
  })
})

describe('the redaction marker', () => {
  test('an edit may not add markers', () => {
    expect(addsMark('', `KEY=${MARK}`)).toBe(true)
    expect(addsMark(`a ${MARK}`, `b ${MARK}`)).toBe(false)
    expect(addsMark(`a ${MARK}`, 'a value')).toBe(false)
    expect(addsMark('plain', 'plain too')).toBe(false)
  })
})

test('an Edit that writes the marker never reaches the tool', async ($, on) => {
  let ran = false
  on('tool.call', { tool: 'Edit' }, () => {
    ran = true
    return { deny: 'reached the tool' }
  })
  const r = await $.tool.call({ tool: 'Edit', file_path: 'src/config.ts', old_string: 'apiKey: x', new_string: `apiKey: ${MARK}` })
  expect(ran).toBe(false)
  expect(JSON.stringify(r)).toContain('guard:')
})

// A repo at Z:/r. `git status` and `git log` answer what the test gives them.
function gitRepo(on: On, answers: { status?: string; log?: string }) {
  const state = { ran: [] as string[], gitRuns: [] as string[] }
  const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('session.cwd', () => ({ value: 'Z:/r' }))
  on('fs.exists', () => ({ value: false }))
  on('ui.status', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    state.gitRuns.push(`${e.argv.join(' ')} @ ${e.init?.cwd}`)
    if (e.argv[1] === 'status') return out(answers.status ?? '')
    if (e.argv[1] === 'log') return e.argv[2] === '@{u}..HEAD' ? out('', 128) : out(answers.log ?? '') // no upstream: falls back to origin/HEAD
    return out('Z:/r\nmain\n')
  })
  const reached = (command: string) => {
    state.ran.push(command)
    return { result: { stdout: '', stderr: '', interrupted: false } }
  }
  on('tool.call', { tool: 'Bash' }, (_, e) => reached(e.command))
  on('tool.call', { tool: 'PowerShell' }, (_, e) => reached(e.command))
  return state
}

test('git add -A is denied while an untracked secret file would be staged', async ($, on) => {
  const state = gitRepo(on, { status: '?? .env\n?? notes.md\n' })
  const r = await $.tool.call({ tool: 'Bash', command: 'cd /z/r/web && git add -A && git commit -m wip' })
  expect(state.ran).toEqual([])
  expect(JSON.stringify(r)).toContain('guard: .env would be staged')
  expect(state.gitRuns).toContain('git status --porcelain --untracked-files=all @ Z:/r/web') // in the folder the command names
})

test('git push is denied while the commits to push hold a secret file', async ($, on) => {
  const state = gitRepo(on, { log: 'src/a.ts\n.dev.vars\n' })
  const r = await $.tool.call({ tool: 'PowerShell', command: 'git push origin main' })
  expect(state.ran).toEqual([])
  expect(JSON.stringify(r)).toContain('guard: the commits to push touch .dev.vars')
  expect(state.gitRuns.filter(run => run.startsWith('git log'))).toEqual([
    'git log @{u}..HEAD --name-only --format= @ Z:/r',
    'git log origin/HEAD..HEAD --name-only --format= @ Z:/r',
  ])
})

test('git add -A and git push run when no secret file is involved', async ($, on) => {
  const state = gitRepo(on, { status: '?? notes.md\n M src/a.ts\n', log: 'src/a.ts\n.env.example\n' })
  await $.tool.call({ tool: 'Bash', command: 'git add -A' })
  await $.tool.call({ tool: 'Bash', command: 'git push' })
  expect(state.ran).toEqual(['git add -A', 'git push'])
})
