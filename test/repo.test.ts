// Repository hygiene that would otherwise only show up in a review.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

describe('release check', () => {
  const script = fileURLToPath(new URL('../scripts/release-check.sh', import.meta.url))
  const runIn = (readme: string, pkg: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'mnemo-release-'))
    writeFileSync(join(dir, 'README.md'), readme)
    writeFileSync(join(dir, 'package.json'), pkg)
    return spawnSync('bash', [script], { cwd: dir, encoding: 'utf8' })
  }

  it('refuses a tag while a version placeholder or a vendored SDK is in place', () => {
    const r = runIn('Requires Mnema Talk MNEMA_MIN_VERSION or newer', '{"dependencies": {"@mnema-xyz/bot-sdk": "file:vendor/sdk.tgz"}}')
    assert.equal(r.status, 1)
    assert.match(r.stderr, /MNEMA_MIN_VERSION/)
    assert.match(r.stderr, /vendor/)
  })

  it('passes for the repository as it is', () => {
    assert.equal(runIn(read('README.md'), read('package.json')).status, 0)
  })
})

describe('repository', () => {
  it('names the Mnema Talk version Mnemo needs, before the quick start', () => {
    const readme = read('README.md')
    const need = readme.indexOf('Requires Mnema Talk')
    assert.ok(need > 0 && need < readme.indexOf('### 1. Add Mnemo'), 'stated before step 1')
    assert.match(readme, /the first release that contains the bot platform \(3\.1 or later\)/)
  })


  it('documents running under a dedicated uid instead of the image default 1000', () => {
    assert.match(read('docker-compose.yml'), /^ {4}# user: "10002:10002"$/m)
    // 10001 is Mnema Talk's uid on the same host: it may only appear in a "never" warning
    for (const f of ['README.md', 'docker-compose.yml']) {
      for (const line of read(f).split('\n').filter((l) => l.includes('10001'))) assert.match(line, /never|not|Talk/i, `${f}: ${line}`)
    }
    assert.doesNotMatch(read('README.md'), /chown[^\n]*10001|--user 10001|user: "10001/)
    assert.match(read('README.md'), /never `10001`/)
    assert.match(read('README.md'), /Run under a dedicated uid on a shared host/)
    assert.match(read('README.md'), /Extra Parameters/)
  })

  it('keeps secrets, state and bulk out of the Docker build context', () => {
    const ignored = read('.dockerignore').split('\n').map((l) => l.trim())
    for (const p of ['.env', '.env.*', '.git', 'node_modules', 'data', 'test/integration/mnemo.log']) assert.ok(ignored.includes(p), p)
    assert.ok(ignored.includes('!.env.example'))
  })

  it('does not let Dependabot move the base image to another Node major', () => {
    const cfg = read('.github/dependabot.yml')
    const docker = cfg.slice(cfg.indexOf('package-ecosystem: docker'), cfg.indexOf('package-ecosystem: github-actions'))
    assert.match(docker, /dependency-name: node[\s\S]*version-update:semver-major/)
  })
})

describe('release workflow', () => {
  const wf = read('.github/workflows/release.yml')
  const job = (name: string) => {
    const start = wf.indexOf(`\n  ${name}:\n`)
    assert.ok(start >= 0, `job ${name} exists`)
    const rest = wf.slice(start + 1)
    const next = rest.slice(1).search(/\n {2}[a-z-]+:\n/)
    return next < 0 ? rest : rest.slice(0, next + 1)
  }

  it('runs dependency code only in a job without packages or id-token', () => {
    const check = job('check')
    assert.match(check, /npm ci --ignore-scripts/)
    assert.match(check, /npm test/)
    assert.doesNotMatch(check, /packages:|id-token:/)
  })

  it('runs no repository or dependency code in the job that signs the image', () => {
    const image = job('image')
    assert.match(image, /packages: write/)
    assert.match(image, /id-token: write/)
    assert.doesNotMatch(image, /npm |npx |node |setup-node|release-check\.sh|scripts\//)
    assert.match(image, /needs: \[release-please, check\]/)
    assert.match(image, /needs\.check\.result == 'success'/)
    assert.match(image, /git archive/)
    assert.doesNotMatch(image, /context: \.\s/)
  })

  it('keeps the signing identity the host updater expects', () => {
    assert.match(wf, /^name: release$/m)
    assert.match(wf, /cosign sign --yes "\$IMAGE@\$DIGEST"/)
  })
})
