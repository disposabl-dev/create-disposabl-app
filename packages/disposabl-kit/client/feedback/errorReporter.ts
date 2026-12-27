export type RuntimeErrorSubmit = (args: {
  kind: 'bug'; message: string; source: 'runtime'; platform: string; fingerprint: string; context?: string
}) => Promise<unknown>

export function computeErrorFingerprint(message: string, stack = '', platform = 'unknown'): string {
  const frame = stack.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('Error') && !l.includes(message.slice(0, 24))) ?? ''
  const norm = `${platform.toLowerCase()}|${message}|${frame}`.toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<uuid>')
    .replace(/:\d+:\d+/g, ':<line>:<col>').replace(/\b\d{4,}\b/g, '<num>').replace(/\s+/g, ' ').trim().slice(0, 260)
  let h = 0xcbf29ce484222325n
  for (let i = 0; i < norm.length; i++) h = ((h ^ BigInt(norm.charCodeAt(i))) * 0x100000001b3n) & 0xffffffffffffffffn
  return h.toString(16).padStart(16, '0')
}

export function installRuntimeErrorReporter(
  submit: RuntimeErrorSubmit,
  opts: { platform?: string; commitSha?: string; maxPerSession?: number; getRoute?: () => string } = {},
): () => void {
  const g = globalThis as unknown as { addEventListener?: (t: string, fn: (ev: any) => void) => void; removeEventListener?: (t: string, fn: (ev: any) => void) => void; location?: { pathname?: string } }
  if (typeof g.addEventListener !== 'function') return () => {}
  const platform = opts.platform ?? 'web', maxPerSession = opts.maxPerSession ?? 3, seen = new Set<string>()
  let sent = 0

  const report = (rawMessage: string, stack?: string) => {
    if (sent >= maxPerSession) return
    const message = rawMessage.trim().slice(0, 600)
    if (!message || /ResizeObserver loop|Script error\.?$/i.test(message)) return
    const fingerprint = computeErrorFingerprint(message, stack, platform)
    if (seen.has(fingerprint)) return
    seen.add(fingerprint); sent++
    const context = JSON.stringify({ route: opts.getRoute?.() ?? g.location?.pathname ?? '/', platform, ...(opts.commitSha ? { commitSha: opts.commitSha } : {}), ...(stack ? { stack: stack.slice(0, 2500) } : {}) })
    void Promise.resolve(submit({ kind: 'bug', source: 'runtime', platform, fingerprint, message: `[Runtime Error] ${message}`, context })).catch(() => {})
  }

  const onError = (ev: { message?: string; error?: { message?: string; stack?: string } }) =>
    report(ev?.error?.message || ev?.message || 'Uncaught runtime error', ev?.error?.stack)
  const onRejection = (ev: { reason?: unknown }) => {
    const r = ev?.reason
    if (r instanceof Error) report(r.message || 'Unhandled promise rejection', r.stack)
    else if (typeof r === 'string') report(r)
    else if (r && typeof r === 'object' && 'message' in r) report(String((r as { message?: unknown }).message))
  }

  g.addEventListener('error', onError)
  g.addEventListener('unhandledrejection', onRejection)
  return () => { g.removeEventListener?.('error', onError); g.removeEventListener?.('unhandledrejection', onRejection) }
}
