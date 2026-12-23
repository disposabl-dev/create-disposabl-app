#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const kitDir = dirname(fileURLToPath(import.meta.url))
const [command, ...args] = process.argv.slice(2)

const BUN_SCRIPTS = {
  'build-mcp-apps': 'scripts/build-mcp-apps.ts',
  changelog: 'scripts/changelog.ts',
  'check-changelog': 'scripts/check-changelog.ts',
  'cli-manifest': 'scripts/cli-manifest.ts',
  diagrams: 'scripts/diagrams.ts',
  'plan-release': 'scripts/plan-release.ts',
  platforms: 'scripts/platforms.ts',
  'proof-contract': 'scripts/proof-contract.ts',
  'publish-ota': 'scripts/publish-ota.ts',
  'static-docs': 'scripts/static-docs.ts',
  'store-version': 'scripts/store-version.ts',
}

if (!command || command === '--help' || command === '-h' || command === 'help') {
  console.log(
    `Usage: disposabl-kit <command> [args...]\n\nCommands:\n  ${[
      ...Object.keys(BUN_SCRIPTS),
      'eslint-config',
      'macos-build',
    ]
      .sort()
      .join('\n  ')}`,
  )
  process.exit(0)
}

if (command === 'eslint-config') {
  console.log(join(kitDir, 'eslint.config.mjs'))
  process.exit(0)
}

if (command === 'macos-build') {
  const result = spawnSync(process.execPath, [join(kitDir, 'macos/build.mjs'), ...args], {
    stdio: 'inherit',
  })
  process.exit(result.status ?? 1)
}

const scriptRel = BUN_SCRIPTS[command]
if (!scriptRel) {
  console.error(`Unknown disposabl-kit command "${command}". Run \`disposabl-kit --help\`.`)
  process.exit(1)
}

const result = spawnSync('bun', [join(kitDir, scriptRel), ...args], { stdio: 'inherit' })
process.exit(result.status ?? 1)
