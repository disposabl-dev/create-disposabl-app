import { describe, expect, test } from 'bun:test'
import { computeErrorFingerprint } from '../client/feedback/errorReporter'
import {
  DEFAULT_FEEDBACK_MODEL,
  FEEDBACK_LABELS,
  computeFeedbackFingerprint,
  processFeedback,
  publishToGitHub,
  scrubSecrets,
  submitFeedback,
  triageFeedbackWithDecisionModel,
} from '../server/feedback'

describe('GitHub-Issues error & feedback loop (zero extra DB tables)', () => {
  test('uses google/gemini-decision-2 by default and exports complete FEEDBACK_LABELS catalog', () => {
    expect(DEFAULT_FEEDBACK_MODEL).toBe('google/gemini-decision-2')
    const expected = [
      'bug',
      'feedback',
      'crash',
      'security',
      'performance',
      'ux',
      'enhancement',
      'docs',
      'priority:critical',
      'priority:high',
      'priority:medium',
      'priority:low',
      'source:human',
      'source:agent',
      'source:runtime',
      'triage:needed',
      'needs-repro',
    ]
    for (const label of expected) {
      expect(FEEDBACK_LABELS[label]).toBeDefined()
      expect(FEEDBACK_LABELS[label].color).toMatch(/^[0-9a-f]{6}$/i)
      expect(FEEDBACK_LABELS[label].description.length).toBeGreaterThan(5)
    }
  })

  test('normalizes volatile IDs/line numbers into stable fingerprints', async () => {
    const a = await computeFeedbackFingerprint({
      kind: 'bug',
      platform: 'ios',
      message: 'TypeError: Cannot read id 550e8400-e29b-41d4-a716-446655440000 at app.js:42:19',
    })
    const b = await computeFeedbackFingerprint({
      kind: 'bug',
      platform: 'ios',
      message: 'TypeError: Cannot read id 11111111-2222-3333-4444-555555555555 at app.js:99:4',
    })
    expect(a).toBe(b)
    expect(a).toMatch(/^[a-f0-9]{16}$/)

    const c1 = computeErrorFingerprint('Null reference 123456', 'Error\n at render (App.tsx:10:5)', 'android')
    const c2 = computeErrorFingerprint('Null reference 987654', 'Error\n at render (App.tsx:88:12)', 'android')
    expect(c1).toBe(c2)
  })

  test('scrubs tokens and local usernames before creating GitHub issues', () => {
    const cleaned = scrubSecrets('Bearer secret_token_1234567890 in /Users/alice/app/file.ts?key=supersecret')
    expect(cleaned).not.toContain('secret_token_1234567890')
    expect(cleaned).not.toContain('alice')
    expect(cleaned).not.toContain('supersecret')
  })

  test('submitFeedback validates optional title and schedules background processing', async () => {
    const scheduled: Array<{ delay: number; args: Record<string, unknown> }> = []
    const ctx = {
      scheduler: {
        runAfter: async (delay: number, _ref: unknown, args: Record<string, unknown>) => {
          scheduled.push({ delay, args })
          return 'sched_1'
        },
      },
    } as any

    const ok = await submitFeedback(ctx, {
      kind: 'bug',
      title: '  Checkout freeze on iOS  ',
      message: '  App hangs after tapping Pay  ',
    })
    expect(ok.accepted).toBe(true)
    expect(ok.reportId).toMatch(/^fb_/)
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0].args.title).toBe('Checkout freeze on iOS')
    expect(scheduled[0].args.message).toBe('App hangs after tapping Pay')
    expect(scheduled[0].args.source).toBe('human')

    await expect(
      submitFeedback(ctx, { kind: 'bug', title: 'x'.repeat(201), message: 'Valid body' }),
    ).rejects.toThrow('INVALID_FEEDBACK')
    await expect(submitFeedback(ctx, { kind: 'bug', message: '   ' })).rejects.toThrow('INVALID_FEEDBACK')
  })

  test('triageFeedbackWithDecisionModel calls /alpha/decisions with Gemini Decision 2, caps top 3 labels, and handles needsRepro', async () => {
    let capturedUrl = ''
    let capturedAuth = ''
    let capturedBody: Record<string, any> | null = null

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input)
      const headers = new Headers(init?.headers)
      capturedAuth = headers.get('Authorization') ?? ''
      capturedBody = JSON.parse(String(init?.body))
      return Response.json({
        id: 'dec_123',
        model: 'google/gemini-decision-2',
        answers: {
          kind: { type: 'choice', choice: 'bug', probabilities: { bug: 0.96, feedback: 0.04 } },
          priority: {
            type: 'choice',
            choice: 'high',
            probabilities: { critical: 0.1, high: 0.82, medium: 0.06, low: 0.02 },
          },
          crash: { type: 'noul', noul: 0.91 },
          performance: { type: 'noul', noul: 0.78 },
          ux: { type: 'noul', noul: 0.85 },
          security: { type: 'noul', noul: 0.7 },
          enhancement: { type: 'noul', noul: 0.2 },
          docs: { type: 'noul', noul: 0.64 },
          needsRepro: { type: 'noul', noul: 0.84 },
        },
        usage: { input_tokens: 142, output_tokens: 0, cost: 0.00001 },
      })
    }) as typeof fetch

    const result = await triageFeedbackWithDecisionModel(
      {
        kind: 'feedback',
        source: 'human',
        platform: 'ios',
        title: 'App hangs on submit',
        message: 'It freezes when I tap submit',
      },
      { baseUrl: 'https://gateway.convex.dev/', token: 'gw_secret', fetchImpl: mockFetch },
    )

    expect(capturedUrl).toBe('https://gateway.convex.dev/alpha/decisions')
    expect(capturedAuth).toBe('Bearer gw_secret')
    expect(capturedBody?.model).toBe('google/gemini-decision-2')
    expect(capturedBody?.state).toMatchObject({
      reportedKind: 'feedback',
      source: 'human',
      platform: 'ios',
      title: 'App hangs on submit',
    })
    expect(Object.keys(capturedBody?.questions ?? {}).sort()).toEqual([
      'crash',
      'docs',
      'enhancement',
      'kind',
      'needsRepro',
      'performance',
      'priority',
      'security',
      'ux',
    ])

    expect(result).not.toBeNull()
    expect(result?.kind).toBe('bug') // confident override (0.96 >= 0.7)
    expect(result?.priority).toBe('high')
    // 4 categories >= 0.65 (crash 0.91, ux 0.85, performance 0.78, security 0.70) -> top 3 descending!
    expect(result?.labels).toEqual(['crash', 'ux', 'performance'])
    expect(result?.needsRepro).toBe(true)
    expect(result?.confidence.kind).toBe(0.96)
    expect(result?.confidence.priority).toBe(0.82)

    // Runtime errors never emit needsRepro even if noul >= 0.7
    const runtimeResult = await triageFeedbackWithDecisionModel(
      {
        kind: 'bug',
        source: 'runtime',
        platform: 'web',
        message: 'TypeError: undefined',
      },
      { baseUrl: 'https://gateway.convex.dev', token: 'gw_secret', fetchImpl: mockFetch },
    )
    expect(runtimeResult?.needsRepro).toBe(false)
  })

  test('triageFeedbackWithDecisionModel preserves input.kind on low-confidence override and falls back cleanly on errors', async () => {
    const lowConfidenceFetch = (async () =>
      Response.json({
        model: 'google/gemini-decision-2',
        answers: {
          kind: { type: 'choice', choice: 'feedback', probabilities: { bug: 0.45, feedback: 0.55 } },
          priority: { type: 'choice', choice: 'medium', probabilities: { medium: 0.75 } },
        },
      })) as typeof fetch

    const res = await triageFeedbackWithDecisionModel(
      { kind: 'bug', source: 'human', platform: 'web', message: 'Button feels broken' },
      { baseUrl: 'https://gw.test', token: 'tok', fetchImpl: lowConfidenceFetch },
    )
    expect(res?.kind).toBe('bug')

    // Missing credentials -> null
    expect(
      await triageFeedbackWithDecisionModel(
        { kind: 'bug', source: 'human', platform: 'web', message: 'hi' },
        { baseUrl: null, token: null },
      ),
    ).toBeNull()

    // HTTP 500 -> null
    expect(
      await triageFeedbackWithDecisionModel(
        { kind: 'bug', source: 'human', platform: 'web', message: 'hi' },
        { baseUrl: 'https://gw.test', token: 'tok', fetchImpl: (async () => new Response('err', { status: 500 })) as typeof fetch },
      ),
    ).toBeNull()

    // Network failure -> null
    expect(
      await triageFeedbackWithDecisionModel(
        { kind: 'bug', source: 'human', platform: 'web', message: 'hi' },
        {
          baseUrl: 'https://gw.test',
          token: 'tok',
          fetchImpl: (async () => {
            throw new Error('network down')
          }) as typeof fetch,
        },
      ),
    ).toBeNull()
  })

  test('processFeedback end-to-end formats structured Markdown body, scrubs PII, applies decision labels, and supports free-tier fallback', async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = []
    const deletedStorageIds: string[] = []
    const ctx = {
      storage: {
        get: async () => null,
        delete: async (id: string) => {
          deletedStorageIds.push(id)
        },
      },
    } as any

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ url, method, body })
      if (url.endsWith('/alpha/decisions')) {
        return Response.json({
          id: 'dec_1',
          model: 'google/gemini-decision-2',
          answers: {
            kind: { type: 'choice', choice: 'bug', probabilities: { bug: 0.94, feedback: 0.06 } },
            priority: { type: 'choice', choice: 'critical', probabilities: { critical: 0.91 } },
            security: { type: 'noul', noul: 0.88 },
            crash: { type: 'noul', noul: 0.72 },
            needsRepro: { type: 'noul', noul: 0.75 },
          },
        })
      }
      if (url.endsWith('/repos/acme/app/issues') && method === 'POST') {
        return Response.json({
          number: 42,
          html_url: 'https://github.com/acme/app/issues/42',
          labels: [
            { name: 'bug', description: 'Already described' },
            { name: 'priority:critical', description: '' },
            { name: 'platform:ios', description: '' },
          ],
        })
      }
      return Response.json({ ok: true })
    }) as typeof fetch

    const triaged = await processFeedback(
      ctx,
      {
        reportId: 'fb_e2e_1',
        kind: 'bug',
        title: 'Auth leak with Bearer secret_token_abcdefghijk',
        message: 'Found leak in /Users/bob/project/auth.ts with token sk-1234567890abcdef12345',
        source: 'agent',
        platform: 'ios',
        context: JSON.stringify({ route: '/login', header: 'Bearer secret_token_abcdefghijk' }),
      },
      { FEEDBACK_GITHUB_REPO: 'acme/app', GITHUB_TOKEN: 'gh_tok' },
      { fetchImpl: mockFetch, decision: { baseUrl: 'https://gw.test', token: 'gw_tok' } },
    )

    expect(triaged).toEqual({ delivered: true, aiProcessed: true, deduplicated: false })
    const issueCall = calls.find((c) => c.url.endsWith('/repos/acme/app/issues') && c.method === 'POST')
    expect(issueCall?.body.title).toBe('Auth leak with Bearer [redacted]')
    expect(issueCall?.body.title).not.toContain('secret_token_abcdefghijk')
    expect(issueCall?.body.labels).toEqual([
      'bug',
      'crash',
      'needs-repro',
      'platform:ios',
      'priority:critical',
      'security',
      'source:agent',
      'triage:needed',
    ])
    expect(issueCall?.body.body).toContain('| **Type** | `bug` (94%) |')
    expect(issueCall?.body.body).toContain('| **Priority** | `critical` (91%) |')
    expect(issueCall?.body.body).toContain('| **Source** | `agent` |')
    expect(issueCall?.body.body).toContain('| **Triage** | `google/gemini-decision-2` |')
    expect(issueCall?.body.body).toContain('### Description')
    expect(issueCall?.body.body).toContain('### Context\n\n```json')
    expect(issueCall?.body.body).not.toContain('bob')
    expect(issueCall?.body.body).not.toContain('sk-1234567890abcdef12345')
    expect(issueCall?.body.body).not.toContain('secret_token_abcdefghijk')

    // Free-tier fallback when AI Gateway has no baseUrl/token
    calls.length = 0
    const fallback = await processFeedback(
      ctx,
      {
        reportId: 'fb_e2e_2',
        kind: 'feedback',
        message: 'Add dark mode support to the billing screen\nMore details on line two.',
        source: 'human',
        platform: 'web',
      },
      { FEEDBACK_GITHUB_REPO: 'acme/app', GITHUB_TOKEN: 'gh_tok' },
      { fetchImpl: mockFetch, decision: { baseUrl: null, token: null } },
    )

    expect(fallback).toEqual({ delivered: true, aiProcessed: false, deduplicated: false })
    const fallbackIssue = calls.find((c) => c.url.endsWith('/repos/acme/app/issues') && c.method === 'POST')
    expect(fallbackIssue?.body.title).toBe('Add dark mode support to the billing screen')
    expect(fallbackIssue?.body.labels).toEqual(['feedback', 'platform:web', 'source:human', 'triage:needed'])
    expect(fallbackIssue?.body.body).toContain('| **Triage** | `direct fallback` |')
    expect(fallbackIssue?.body.body).not.toContain('| **Priority** |')
    expect(deletedStorageIds).toEqual([])
  })

  test('publishToGitHub creates missing catalog labels via POST without patching existing repo labels', async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = []
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ url, method, body })
      if (url.endsWith('/repos/acme/app/labels') && method === 'POST') {
        // Simulate existing `bug` label with custom repo color (422 already_exists) vs newly created labels (201)
        if (body?.name === 'bug') {
          return Response.json({ message: 'Validation Failed', errors: [{ code: 'already_exists' }] }, { status: 422 })
        }
        return Response.json(body, { status: 201 })
      }
      return Response.json({
        number: 101,
        html_url: 'https://github.com/acme/app/issues/101',
        labels: [
          { name: 'bug', color: 'custom0', description: '' },
          { name: 'priority:high', ...FEEDBACK_LABELS['priority:high'] },
          { name: 'needs-repro', ...FEEDBACK_LABELS['needs-repro'] },
          { name: 'platform:ios', description: '' },
        ],
      })
    }) as typeof fetch

    const res = await publishToGitHub(
      'tok',
      'acme',
      'app',
      {
        reportId: 'fb_style_1',
        title: 'Test label creation',
        body: 'Body',
        labels: ['bug', 'priority:high', 'needs-repro', 'platform:ios'],
        attachments: [],
      },
      mockFetch,
    )

    expect(res).toEqual({
      issueNumber: 101,
      issueUrl: 'https://github.com/acme/app/issues/101',
      deduplicated: false,
    })
    // Never PATCHes existing labels (preserves custom repo color even when description is empty)
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    const labelCreates = calls.filter((c) => c.url.endsWith('/repos/acme/app/labels') && c.method === 'POST')
    // Only catalog labels are pre-created; platform:ios is not in FEEDBACK_LABELS
    expect(labelCreates.map((c) => c.body.name).sort()).toEqual(['bug', 'needs-repro', 'priority:high'])
    expect(labelCreates.find((c) => c.body.name === 'priority:high')?.body).toEqual({
      name: 'priority:high',
      ...FEEDBACK_LABELS['priority:high'],
    })
  })

  test('deduplicates open GitHub issues, merges non-conflicting labels, and escalates priority without creating duplicates', async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = []
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ url, method, body })
      if (url.includes('/search/issues')) {
        return Response.json({
          items: [
            {
              number: 77,
              html_url: 'https://github.com/acme/app/issues/77',
              labels: [{ name: 'bug' }, { name: 'crash' }, { name: 'priority:high' }, { name: 'source:runtime' }],
            },
          ],
        })
      }
      if (url.endsWith('/issues/77/comments')) {
        return Response.json({ id: 999 })
      }
      if (url.endsWith('/issues/77/labels')) {
        return Response.json([{ name: 'platform:ios' }])
      }
      if (url.endsWith('/repos/acme/app/labels')) {
        return Response.json({}, { status: 422 })
      }
      if (method === 'DELETE') {
        return new Response(null, { status: 204 })
      }
      return Response.json({ number: 78, html_url: 'https://github.com/acme/app/issues/78' })
    }) as typeof fetch

    // 1. Lower incoming priority (priority:low) and conflicting kind (feedback) must NOT overwrite or duplicate priority:high / bug
    const lowerRes = await publishToGitHub(
      'tok',
      'acme',
      'app',
      {
        reportId: 'fb_test_low',
        title: '[Runtime Error] Crash on checkout',
        body: 'Stack trace here',
        labels: ['feedback', 'crash', 'platform:ios', 'priority:low', 'source:runtime'],
        fingerprint: 'abcdef0123456789',
        attachments: [],
      },
      mockFetch,
    )

    expect(lowerRes).toEqual({
      issueNumber: 77,
      issueUrl: 'https://github.com/acme/app/issues/77',
      deduplicated: true,
    })
    expect(calls.some((c) => c.url.includes('/issues/77/comments') && c.method === 'POST')).toBe(true)
    expect(calls.some((c) => c.url.endsWith('/repos/acme/app/issues') && c.method === 'POST')).toBe(false)
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    const lowerAdd = calls.find((c) => c.url.endsWith('/issues/77/labels') && c.method === 'POST')
    expect(lowerAdd?.body).toEqual({ labels: ['platform:ios'] })

    // 2. Strictly higher incoming priority (priority:critical > priority:high) replaces priority:high cleanly
    calls.length = 0
    const higherRes = await publishToGitHub(
      'tok',
      'acme',
      'app',
      {
        reportId: 'fb_test_crit',
        title: '[Runtime Error] Crash on checkout',
        body: 'Escalated crash',
        labels: ['bug', 'crash', 'priority:critical', 'source:runtime'],
        fingerprint: 'abcdef0123456789',
        attachments: [],
      },
      mockFetch,
    )

    expect(higherRes.deduplicated).toBe(true)
    const higherAdd = calls.find((c) => c.url.endsWith('/issues/77/labels') && c.method === 'POST')
    expect(higherAdd?.body).toEqual({ labels: ['priority:critical'] })
    const removedPriority = calls.find((c) => c.method === 'DELETE')
    expect(removedPriority?.url).toBe('https://api.github.com/repos/acme/app/issues/77/labels/priority%3Ahigh')
  })
})
