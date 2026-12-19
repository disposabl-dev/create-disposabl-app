#!/usr/bin/env bun
/**
 * Generate a Before / After Verification Proof for any Disposabl app or PR.
 * Usage: bun scripts/verify-proof.ts [--base <ref>] [--slots <list>|--all] [--no-peach] [--no-verify]
 *   [--summary <text>] [--out <dir>] [--attach-preview <appId:slug>] [--post-pr]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const MARKER = '<!-- disposabl-verify-proof -->'
const PEACH_URL = 'http://127.0.0.1:7670'
const DEFAULT_SLOTS = 'ios-17-pro,and-pixel-10,ios-duo-book'

interface CheckMetrics {
  checkErrors: number; verifyPassed: number; verifyFailed: number; overflows: number
  slowFramePct: number | null; consoleErrors: number | null
  propertyTestsPassed: number | null; propertyTestsFailed: number | null
}
interface ProofImage { file: string; device: string; label: string; stage: 'before' | 'after'; url?: string; storageId?: string }
interface StageResult { ref: string; commitSha: string; checks: CheckMetrics; images: ProofImage[] }

const getFlag = (argv: string[], name: string) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined }
const runCmd = (cmd: string[], cwd: string, timeoutMs = 180_000) => {
  const res = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs })
  return { ok: res.exitCode === 0, code: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() }
}
async function runCmdAsync(cmd: string[], cwd: string, timeoutMs = 180_000) {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' })
  const timer = setTimeout(() => proc.kill(), timeoutMs)
  try {
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { ok: code === 0, code, stdout, stderr }
  } finally { clearTimeout(timer) }
}
function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const t = raw.trim()
  if (!t) return null
  try { return JSON.parse(t) as Record<string, unknown> } catch {
    const s = t.indexOf('{'), e = t.lastIndexOf('}')
    if (s >= 0 && e > s) try { return JSON.parse(t.slice(s, e + 1)) as Record<string, unknown> } catch { return null }
    return null
  }
}

function countDiagnostics(json: Record<string, unknown> | null, ok: boolean, out: string): number {
  if (json) {
    if (typeof json.errors === 'number') return json.errors
    if (Array.isArray(json.errors)) return json.errors.length
    if (Array.isArray(json.diagnostics)) return json.diagnostics.filter((d) => !d || typeof d !== 'object' || (d as { severity?: string }).severity !== 'warning').length
  }
  return ok ? 0 : Math.max(1, out.match(/\berror\b/gi)?.length ?? 1)
}

function parseVerifyOutput(json: Record<string, unknown> | null, ok: boolean): Pick<CheckMetrics, 'verifyPassed' | 'verifyFailed' | 'overflows' | 'slowFramePct'> {
  if (!json) return { verifyPassed: ok ? 1 : 0, verifyFailed: ok ? 0 : 1, overflows: 0, slowFramePct: null }
  const audits = Array.isArray(json.audits) ? (json.audits as Array<Record<string, unknown>>) : []
  const tests = Array.isArray(json.tests) ? (json.tests as Array<Record<string, unknown>>) : []
  let verifyPassed = 0, verifyFailed = 0, overflows = 0
  const slowPcts: number[] = []
  for (const a of audits) {
    if (a.passed === true) verifyPassed++; else if (a.passed === false) verifyFailed++
    if (Array.isArray(a.overflow)) overflows += a.overflow.length
    if (Array.isArray(a.dynamicTypeOverflow)) overflows += a.dynamicTypeOverflow.length
    const pct = (a.scroll as { performance?: { overRefreshPct?: number } } | undefined)?.performance?.overRefreshPct
    if (typeof pct === 'number') slowPcts.push(pct)
  }
  for (const t of tests) { if (t.passed === true || t.status === 'passed') verifyPassed++; else if (t.passed === false || t.status === 'failed') verifyFailed++ }
  if (!audits.length && !tests.length) { verifyPassed = json.passed === true || ok ? 1 : 0; verifyFailed = verifyPassed ? 0 : 1 }
  return { verifyPassed, verifyFailed, overflows, slowFramePct: slowPcts.length ? Number((slowPcts.reduce((s, n) => s + n, 0) / slowPcts.length).toFixed(1)) : null }
}

const findTestFiles = (root: string) =>
  [...new Bun.Glob('**/*.test.{ts,tsx,js,mjs}').scanSync({ cwd: root })].filter((p) => !p.includes('node_modules/') && !p.includes('/dist/') && !p.includes('.one/') && !p.endsWith('.one.test.ts'))

async function peachApi<T = Record<string, unknown>>(path: string, body?: unknown, timeoutMs = 60_000): Promise<T | null> {
  try {
    const res = await fetch(`${PEACH_URL}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    return res.ok ? ((await res.json().catch(() => ({}))) as T) : null
  } catch { return null }
}

async function capturePeachCanvas(repoRoot: string, outDir: string, stage: 'before' | 'after', slots: string): Promise<{ consoleErrors: number | null; images: ProofImage[] }> {
  const appDir = join(repoRoot, 'apps/app')
  if (!existsSync(appDir) || !(await peachApi('/health', undefined, 1500))) return { consoleErrors: null, images: [] }
  const port = 3400 + Math.floor(Math.random() * 400)
  const devProc = Bun.spawn(['bunx', 'one', 'dev', '--port', String(port)], { cwd: appDir, stdout: 'ignore', stderr: 'ignore' })
  const slotList = slots === 'all' ? undefined : slots.split(',').map((s) => s.trim()).filter(Boolean)
  try {
    let up = false
    for (let i = 0; i < 60 && !up; i++) {
      try { const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) }); if (r.ok || r.status < 500) up = true } catch { /* wait */ }
      if (!up) await Bun.sleep(500)
    }
    if (!up) return { consoleErrors: null, images: [] }

    await peachApi('/api/load', { url: `http://127.0.0.1:${port}`, ...(slotList ? { slots: slotList } : {}) })
    await Bun.sleep(2500)
    const errRes = await peachApi<{ errors?: Record<string, unknown[]> }>('/api/errors', { ...(slotList ? { slots: slotList } : {}) }, 20_000)
    const consoleErrors = errRes?.errors ? Object.values(errRes.errors).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0) : null

    const shotDir = join(outDir, stage)
    mkdirSync(shotDir, { recursive: true })
    await peachApi('/api/capture', { dir: shotDir, ...(slotList ? { slots: slotList } : {}) })
    const images: ProofImage[] = existsSync(shotDir)
      ? readdirSync(shotDir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort().map((f) => {
          const device = f.replace(/\.(png|jpe?g|webp)$/i, '')
          return { file: join(shotDir, f), device, label: `${stage.toUpperCase()} · ${device}`, stage }
        })
      : []
    return { consoleErrors, images }
  } finally { devProc.kill() }
}

async function runStage(opts: { repoRoot: string; outDir: string; stage: 'before' | 'after'; ref: string; slots: string; skipVerify: boolean; skipPeach: boolean }): Promise<StageResult> {
  const { repoRoot, outDir, stage, ref, slots, skipVerify, skipPeach } = opts
  const appDir = join(repoRoot, 'apps/app')
  const shaRes = runCmd(['git', 'rev-parse', '--short', 'HEAD'], repoRoot, 10_000)
  const unitTests = findTestFiles(repoRoot)
  const [checkRes, verifyMetrics, unitTestMetrics] = await Promise.all([
    runCmdAsync(['bunx', 'one', 'check', '--format', 'json'], appDir, 120_000),
    skipVerify
      ? Promise.resolve({ verifyPassed: 0, verifyFailed: 0, overflows: 0, slowFramePct: null as number | null })
      : runCmdAsync(['bunx', 'one', 'verify', '--fps', '--json'], appDir, 180_000).then((r) => parseVerifyOutput(parseJsonSafe(r.stdout), r.ok)),
    unitTests.length
      ? runCmdAsync(['bun', 'test', ...unitTests], repoRoot, 120_000).then((r) => {
          const combined = `${r.stdout}\n${r.stderr}`
          const p = combined.match(/(\d+)\s+pass/i), f = combined.match(/(\d+)\s+fail/i)
          return { propertyTestsPassed: p ? +p[1] : r.ok ? unitTests.length : 0, propertyTestsFailed: f ? +f[1] : r.ok ? 0 : 1 }
        })
      : Promise.resolve({ propertyTestsPassed: null as number | null, propertyTestsFailed: null as number | null }),
  ])
  const peach = skipPeach ? { consoleErrors: null, images: [] } : await capturePeachCanvas(repoRoot, outDir, stage, slots)
  return {
    ref,
    commitSha: shaRes.ok ? shaRes.stdout.trim() : ref,
    checks: { checkErrors: countDiagnostics(parseJsonSafe(checkRes.stdout), checkRes.ok, `${checkRes.stdout}\n${checkRes.stderr}`), ...verifyMetrics, consoleErrors: peach.consoleErrors, ...unitTestMetrics },
    images: peach.images,
  }
}

const fmtDelta = (b: number | null, a: number | null, lowerIsBetter = true, suffix = '') => {
  if (b === null || a === null) return '—'
  const diff = Number((a - b).toFixed(1))
  return diff === 0 ? '—' : `${(lowerIsBetter ? diff < 0 : diff > 0) ? '✅' : '⚠️'} ${diff > 0 ? '+' : ''}${diff}${suffix}`
}

function buildMarkdown(after: StageResult, before: StageResult | null, summary?: string): string {
  const lines = [
    MARKER,
    `## Verification Proof (\`${after.ref}\` \`${after.commitSha}\`${before ? ` vs \`${before.ref}\` \`${before.commitSha}\`` : ''})`,
    '',
    ...(summary?.trim() ? [summary.trim(), ''] : []),
  ]
  const rows: Array<[string, string, string, string]> = [
    ['`one check` errors', String(before?.checks.checkErrors ?? ''), before ? String(after.checks.checkErrors) : after.checks.checkErrors === 0 ? '✅ 0' : `❌ ${after.checks.checkErrors}`, fmtDelta(before?.checks.checkErrors ?? null, after.checks.checkErrors)],
    ['`one verify` tests', before ? `${before.checks.verifyPassed} pass / ${before.checks.verifyFailed} fail` : '', `${after.checks.verifyPassed} pass / ${after.checks.verifyFailed} fail`, fmtDelta(before?.checks.verifyFailed ?? null, after.checks.verifyFailed)],
    ['Layout overflows', String(before?.checks.overflows ?? ''), before ? String(after.checks.overflows) : after.checks.overflows === 0 ? '✅ 0' : `⚠️ ${after.checks.overflows}`, fmtDelta(before?.checks.overflows ?? null, after.checks.overflows)],
    ...(before?.checks.slowFramePct != null || after.checks.slowFramePct != null ? [['Slow frames (>16ms)', `${before?.checks.slowFramePct ?? '—'}%`, `${after.checks.slowFramePct ?? '—'}%`, fmtDelta(before?.checks.slowFramePct ?? null, after.checks.slowFramePct, true, '%')] as [string, string, string, string]] : []),
    ...(before?.checks.consoleErrors != null || after.checks.consoleErrors != null ? [['Peach console errors', String(before?.checks.consoleErrors ?? '—'), String(after.checks.consoleErrors ?? '—'), fmtDelta(before?.checks.consoleErrors ?? null, after.checks.consoleErrors)] as [string, string, string, string]] : []),
    ...(before?.checks.propertyTestsPassed != null || after.checks.propertyTestsPassed != null ? [['Unit / property tests', `${before?.checks.propertyTestsPassed ?? 0} pass / ${before?.checks.propertyTestsFailed ?? 0} fail`, `${after.checks.propertyTestsPassed ?? 0} pass / ${after.checks.propertyTestsFailed ?? 0} fail`, fmtDelta(before?.checks.propertyTestsFailed ?? null, after.checks.propertyTestsFailed)] as [string, string, string, string]] : []),
  ]
  lines.push(before ? '| Check | Before | After | Delta |' : '| Check | Result |', before ? '| --- | --- | --- | --- |' : '| --- | --- |')
  for (const [label, bVal, aVal, delta] of rows) lines.push(before ? `| ${label} | ${bVal} | ${aVal} | ${delta} |` : `| ${label} | ${aVal} |`)

  const devices = [...new Set([...(before?.images.map((i) => i.device) ?? []), ...after.images.map((i) => i.device)])]
  if (devices.length) {
    lines.push('', '### Visual Proof', '', before?.images.length ? '| Device | Before | After |' : '| Device | Screenshot |', before?.images.length ? '| --- | --- | --- |' : '| --- | --- |')
    for (const dev of devices) {
      const b = before?.images.find((i) => i.device === dev), a = after.images.find((i) => i.device === dev)
      const cell = (img: ProofImage | undefined, prefix: string) => img?.url ? `![${prefix}${dev}](${img.url})` : img ? `\`${img.file}\`` : '—'
      lines.push(before?.images.length ? `| \`${dev}\` | ${cell(b, 'Before ')} | ${cell(a, 'After ')} |` : `| \`${dev}\` | ${cell(a, '')} |`)
    }
  }
  return `${lines.join('\n')}\n`
}

async function attachToPreview(target: string, after: StageResult, before: StageResult | null, summary: string | undefined, repoRoot: string) {
  const [appId, previewSlug] = target.split(':')
  if (!appId || !previewSlug) throw new Error('--attach-preview expects <appId>:<previewSlug>')
  const allImages = [...(before?.images ?? []), ...after.images]
  const uploaded = (await Promise.all(allImages.map(async (img) => {
    const up = parseJsonSafe((await runCmdAsync(['disposabl', 'previews', 'create-proof-upload-url', '--no-update'], repoRoot, 30_000)).stdout)
    if (typeof up?.uploadUrl !== 'string') return null
    const res = await fetch(up.uploadUrl, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: readFileSync(img.file) })
    const json = (await res.json().catch(() => null)) as { storageId?: string } | null
    if (!json?.storageId) return null
    img.storageId = json.storageId
    return { storageId: json.storageId, label: img.label, device: img.device, stage: img.stage }
  }))).filter((x): x is { storageId: string; label: string; device: string; stage: 'before' | 'after' } => x !== null)

  const payload = {
    appId, previewSlug, proofs: uploaded,
    verification: {
      ...(summary && { summary }), ...(before && { baseRef: before.ref }), commitSha: after.commitSha,
      checks: {
        checkErrors: after.checks.checkErrors, verifyPassed: after.checks.verifyPassed, verifyFailed: after.checks.verifyFailed, overflows: after.checks.overflows,
        ...(after.checks.slowFramePct !== null && { slowFramePct: after.checks.slowFramePct }),
        ...(after.checks.consoleErrors !== null && { consoleErrors: after.checks.consoleErrors }),
        ...(after.checks.propertyTestsPassed !== null && { propertyTestsPassed: after.checks.propertyTestsPassed }),
      },
    },
  }
  const attachJson = parseJsonSafe(runCmd(['disposabl', 'previews', 'attach-proof', '--no-update', '--json', JSON.stringify(payload)], repoRoot, 30_000).stdout)
  const proofUrls = Array.isArray(attachJson?.proofUrls) ? (attachJson.proofUrls as Array<{ storageId?: string; url?: string }>) : []
  for (const img of allImages) { const url = proofUrls.find((u) => u.storageId === img.storageId)?.url; if (url) img.url = url }
}

function postOrUpdatePrComment(repoRoot: string, markdown: string) {
  const num = parseJsonSafe(runCmd(['gh', 'pr', 'view', '--json', 'number,url'], repoRoot, 15_000).stdout)?.number
  if (typeof num !== 'number') return console.warn('[verify-proof] No open PR found for current branch; skipping --post-pr.')
  let existingId: number | null = null
  try { existingId = (JSON.parse(runCmd(['gh', 'api', `repos/{owner}/{repo}/issues/${num}/comments`], repoRoot, 15_000).stdout) as Array<{ id?: number; body?: string }>).find((c) => c.body?.includes(MARKER))?.id ?? null } catch { /* ignore */ }
  const res = existingId
    ? runCmd(['gh', 'api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existingId}`, '-f', `body=${markdown}`], repoRoot, 20_000)
    : runCmd(['gh', 'pr', 'comment', String(num), '--body', markdown], repoRoot, 20_000)
  console[res.ok ? 'log' : 'warn'](`[verify-proof] ${res.ok ? `${existingId ? 'Updated' : 'Posted'} PR #${num} verification comment.` : `Failed to post PR comment: ${res.stderr}`}`)
}

async function runBeforeStage(repoRoot: string, baseRef: string, outDir: string, slots: string, skipVerify: boolean, skipPeach: boolean): Promise<StageResult | null> {
  if (!runCmd(['git', 'rev-parse', '--verify', baseRef], repoRoot, 10_000).ok) return null
  const wtDir = join(tmpdir(), `disposabl-verify-before-${Date.now()}`)
  if (!runCmd(['git', 'worktree', 'add', '--detach', wtDir, baseRef], repoRoot, 30_000).ok) return null
  try {
    for (const rel of ['node_modules', 'apps/app/node_modules', 'packages/disposabl-kit/node_modules', 'packages/backend/node_modules', 'packages/cli/node_modules']) {
      const src = join(repoRoot, rel), dst = join(wtDir, rel)
      if (existsSync(src) && !existsSync(dst)) { mkdirSync(resolve(dst, '..'), { recursive: true }); symlinkSync(src, dst, 'dir') }
    }
    return await runStage({ repoRoot: wtDir, outDir, stage: 'before', ref: baseRef, slots, skipVerify, skipPeach })
  } finally {
    runCmd(['git', 'worktree', 'remove', '--force', wtDir], repoRoot, 20_000)
    rmSync(wtDir, { recursive: true, force: true })
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const repoRoot = resolve(process.cwd())
  const outDir = resolve(repoRoot, getFlag(argv, '--out') ?? '.verify')
  const baseRef = getFlag(argv, '--base')
  const slots = argv.includes('--all') ? 'all' : (getFlag(argv, '--slots') ?? DEFAULT_SLOTS)
  const skipPeach = argv.includes('--no-peach'), skipVerify = argv.includes('--no-verify')
  const summary = getFlag(argv, '--summary'), attachTarget = getFlag(argv, '--attach-preview')
  mkdirSync(outDir, { recursive: true })
  const branchRes = runCmd(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], repoRoot, 10_000)
  const currentRef = branchRes.ok ? branchRes.stdout.trim() : 'HEAD'

  console.log(`[verify-proof] Running checks on ${currentRef}${baseRef ? ` vs ${baseRef}` : ''}...`)
  let after: StageResult, before: StageResult | null = null
  if (baseRef && skipPeach) {
    ;[after, before] = await Promise.all([
      runStage({ repoRoot, outDir, stage: 'after', ref: currentRef, slots, skipVerify, skipPeach }),
      runBeforeStage(repoRoot, baseRef, outDir, slots, skipVerify, skipPeach),
    ])
  } else {
    after = await runStage({ repoRoot, outDir, stage: 'after', ref: currentRef, slots, skipVerify, skipPeach })
    if (baseRef) before = await runBeforeStage(repoRoot, baseRef, outDir, slots, skipVerify, skipPeach)
  }

  if (attachTarget) await attachToPreview(attachTarget, after, before, summary, repoRoot)
  const markdown = buildMarkdown(after, before, summary)
  writeFileSync(join(outDir, 'report.json'), JSON.stringify({ before, after, summary: summary ?? null }, null, 2))
  writeFileSync(join(outDir, 'report.md'), markdown)
  console.log(`\n${markdown}`)
  if (argv.includes('--post-pr')) postOrUpdatePrComment(repoRoot, markdown)
  if (after.checks.checkErrors > 0 || after.checks.verifyFailed > 0 || (after.checks.propertyTestsFailed ?? 0) > 0) process.exitCode = 1
}

await main()
