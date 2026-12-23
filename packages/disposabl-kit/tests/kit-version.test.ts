import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const VERSION_SCRIPT = resolve(import.meta.dir, '../version.mjs')

function setupRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'disposabl-kit-version-'))
  const kitDir = join(dir, 'packages/disposabl-kit')
  mkdirSync(kitDir, { recursive: true })
  // Mirror real Bun workspace root with workspace:* devDependency to ensure version.mjs never hits npm EUNSUPPORTEDPROTOCOL.
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'disposabl-starter',
        private: true,
        workspaces: ['packages/*'],
        devDependencies: { '@disposabl/kit': 'workspace:*' },
      },
      null,
      2,
    ) + '\n',
  )
  copyFileSync(VERSION_SCRIPT, join(kitDir, 'version.mjs'))
  writeFileSync(join(kitDir, 'package.json'), JSON.stringify({ name: '@disposabl/kit', version: '1.0.0' }, null, 2) + '\n')
  writeFileSync(join(kitDir, 'index.ts'), 'export const a = 1\n')

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()

  git('init', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  git('add', '-A')
  git('commit', '-m', 'chore: initial')

  const runVersion = (input: Record<string, unknown> | null) =>
    execFileSync('node', ['version.mjs'], {
      cwd: kitDir,
      input: input ? JSON.stringify(input) : '',
      encoding: 'utf8',
    }).trim()

  return { dir, kitDir, git, runVersion }
}

describe('packages/disposabl-kit/version.mjs', () => {
  test('bootstraps initial version when package is not yet published', () => {
    const repo = setupRepo()
    try {
      expect(repo.runVersion(null)).toBe('v1.0.0')
      const pkg = JSON.parse(readFileSync(join(repo.kitDir, 'package.json'), 'utf8'))
      expect(pkg.version).toBe('1.0.0')
      expect(pkg.gitHead).toBe(repo.git('rev-parse', 'HEAD'))
    } finally {
      rmSync(repo.dir, { recursive: true, force: true })
    }
  })

  test('bumps patch, minor, major, and skips when no kit files changed', () => {
    const repo = setupRepo()
    try {
      const base = repo.git('rev-parse', 'HEAD')
      expect(repo.runVersion({ version: '1.0.1', gitHead: base })).toBe('')

      writeFileSync(join(repo.dir, 'README.md'), '# root only\n')
      repo.git('add', '-A')
      repo.git('commit', '-m', 'feat: unrelated root change')
      expect(repo.runVersion({ version: '1.0.1', gitHead: base })).toBe('')

      writeFileSync(join(repo.kitDir, 'index.ts'), 'export const a = 2\n')
      repo.git('add', '-A')
      repo.git('commit', '-m', 'fix(kit): normalize bin path')
      expect(repo.runVersion({ version: '1.0.1', gitHead: base })).toBe('v1.0.2')

      const afterFix = repo.git('rev-parse', 'HEAD')
      writeFileSync(join(repo.kitDir, 'index.ts'), 'export const a = 3\n')
      repo.git('add', '-A')
      repo.git('commit', '-m', 'feat(kit): add email helpers')
      expect(repo.runVersion({ version: '1.0.2', gitHead: afterFix })).toBe('v1.1.0')

      const afterFeat = repo.git('rev-parse', 'HEAD')
      writeFileSync(join(repo.kitDir, 'index.ts'), 'export const a = 4\n')
      repo.git('add', '-A')
      repo.git('commit', '-m', 'feat(kit)!: change config signature')
      expect(repo.runVersion({ version: '1.1.0', gitHead: afterFeat })).toBe('v2.0.0')
    } finally {
      rmSync(repo.dir, { recursive: true, force: true })
    }
  })

  test('falls back safely to HEAD~1..HEAD when gitHead is not an ancestor (e.g. squash merge)', () => {
    const repo = setupRepo()
    try {
      writeFileSync(join(repo.kitDir, 'index.ts'), 'export const a = 2\n')
      repo.git('add', '-A')
      repo.git('commit', '-m', 'feat(kit): squash merged release')
      expect(
        repo.runVersion({ version: '1.0.1', gitHead: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' }),
      ).toBe('v1.1.0')
    } finally {
      rmSync(repo.dir, { recursive: true, force: true })
    }
  })
})
