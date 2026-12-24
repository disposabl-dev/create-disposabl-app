import { describe, expect, test } from 'bun:test'
import type { GenericId } from 'convex/values'
import {
  AccountDeletionContext,
  useDeleteAccountMutation,
  type DeleteAccountMutation,
} from '../client/auth/client'
import {
  accountDeletionApi,
  purgeUserAccount,
  type AccountDeletionComponents,
} from '../server/auth/users'

type HandlerFn<Args = Record<string, unknown>, Res = unknown> = (
  ctx: unknown,
  args: Args,
) => Promise<Res> | Res

function handlerOf<Args = Record<string, unknown>, Res = unknown>(
  registered: unknown,
): HandlerFn<Args, Res> {
  return (registered as { _handler: HandlerFn<Args, Res> })._handler
}

function makeComponents(includeOptional = true): AccountDeletionComponents {
  const ref = (name: string) => ({ __ref: name }) as never
  const base: AccountDeletionComponents = {
    auth: {
      public: {
        listSessions: ref('auth.public.listSessions'),
        revokeSessions: ref('auth.public.revokeSessions'),
      },
    },
  }
  if (!includeOptional) return base
  return {
    ...base,
    authEmail: { verifiedEmails: { deleteUser: ref('authEmail.verifiedEmails.deleteUser') } },
    authGoogle: { provider: { deleteUser: ref('authGoogle.provider.deleteUser') } },
    authApple: { provider: { deleteUser: ref('authApple.provider.deleteUser') } },
    authUsername: { public: { deleteUsername: ref('authUsername.public.deleteUsername') } },
    files: { lib: { deleteUserFiles: ref('files.lib.deleteUserFiles') } },
    mcp: {
      grants: {
        list: ref('mcp.grants.list'),
        revoke: ref('mcp.grants.revoke'),
      },
    },
    agent: { users: { deleteAllForUserIdAsync: ref('agent.users.deleteAllForUserIdAsync') } },
  }
}

type FakeDesktopRequest = {
  _id: string
  state: { kind: string; userId?: string }
}

function makeFakeCtx(opts: {
  userId?: string | null
  sessions?: Array<{ sessionId: string }>
  grants?: Array<{ _id: string }>
  desktopRequests?: Array<FakeDesktopRequest>
  userExists?: boolean
}) {
  const calls: Array<{ ref: string; args: unknown }> = []
  const deletedRows: Array<{ table: string; id: string }> = []
  const sessions = opts.sessions ?? []
  const grants = opts.grants ?? []
  const desktopRequests = opts.desktopRequests ?? []
  const userExists = opts.userExists ?? true

  const ctx = {
    auth: {
      getUserIdentity: async () => (opts.userId ? { subject: opts.userId } : null),
    },
    runQuery: async (ref: { __ref?: string } | string, args: unknown) => {
      const name = typeof ref === 'string' ? ref : (ref.__ref ?? 'unknown')
      calls.push({ ref: name, args })
      if (name === 'auth.public.listSessions') return sessions
      if (name === 'mcp.grants.list') return grants
      // @convex-dev/auth getAuthUserId internal lookup uses auth:public:getSession
      if (opts.userId && typeof args === 'object' && args !== null && 'sessionId' in args) {
        return { userId: opts.userId }
      }
      return null
    },
    runMutation: async (ref: { __ref?: string } | string, args: unknown) => {
      const name = typeof ref === 'string' ? ref : (ref.__ref ?? 'unknown')
      calls.push({ ref: name, args })
      if (name === 'auth.public.revokeSessions') {
        const ids = (args as { sessionIds: string[] }).sessionIds
        return ids
      }
      if (name === 'mcp.grants.revoke') return true
      return null
    },
    db: {
      query: (table: string) => ({
        withIndex: (index: string, fn: (q: { eq: (f: string, v: unknown) => unknown }) => unknown) => {
          expect(index).toBe('by_user')
          const id = fn({ eq: (field, value) => {
            expect(field).toBe('state.userId')
            return value
          } })
          return { collect: async () => desktopRequests.filter(row => row.state.userId === id) }
        },
      }),
      get: async (table: string, id: string) =>
        table === 'users' && userExists ? { _id: id } : null,
      delete: async (table: string, id: string) => {
        deletedRows.push({ table, id })
      },
    },
  }

  return { ctx, calls, deletedRows }
}

describe('GDPR account deletion helpers', () => {
  test('exports headless client deletion context and mutation type', () => {
    expect(AccountDeletionContext).toBeDefined()
    expect(typeof useDeleteAccountMutation).toBe('function')
    const _typeCheck: DeleteAccountMutation | null = null
    expect(_typeCheck).toBeNull()
  })

  test('purgeUserAccount revokes sessions, erases all installed components, clears desktop approvals, runs onDelete, and deletes user', async () => {
    const components = makeComponents(true)
    const { ctx, calls, deletedRows } = makeFakeCtx({
      sessions: [{ sessionId: 'sess_1' }, { sessionId: 'sess_2' }],
      grants: [{ _id: 'grant_1' }, { _id: 'grant_2' }],
      desktopRequests: [
        { _id: 'req_mine', state: { kind: 'approved', userId: 'user_1' } },
        { _id: 'req_other', state: { kind: 'approved', userId: 'user_2' } },
      ],
      userExists: true,
    })

    let customDeletedFor: string | null = null
    const result = await purgeUserAccount(
      ctx as never,
      components,
      'user_1' as GenericId<'users'>,
      {
        onDelete: async (_ctx, userId) => {
          customDeletedFor = userId
        },
      },
    )

    expect(result).toEqual({ deleted: true, revokedSessions: 2, revokedGrants: 2 })
    expect(customDeletedFor).toBe('user_1')

    const callRefs = calls.map((c) => c.ref)
    expect(callRefs).toContain('auth.public.listSessions')
    expect(callRefs).toContain('auth.public.revokeSessions')
    expect(callRefs).toContain('authEmail.verifiedEmails.deleteUser')
    expect(callRefs).toContain('authGoogle.provider.deleteUser')
    expect(callRefs).toContain('authApple.provider.deleteUser')
    expect(callRefs).toContain('authUsername.public.deleteUsername')
    expect(callRefs).toContain('files.lib.deleteUserFiles')
    expect(callRefs).toContain('agent.users.deleteAllForUserIdAsync')
    expect(callRefs).toContain('mcp.grants.list')
    expect(calls.filter((c) => c.ref === 'mcp.grants.revoke')).toHaveLength(2)

    expect(deletedRows).toEqual([
      { table: 'desktopRequests', id: 'req_mine' },
      { table: 'users', id: 'user_1' },
    ])
  })

  test('purgeUserAccount works cleanly when optional components are omitted and user is already absent', async () => {
    const components = makeComponents(false)
    const { ctx, calls, deletedRows } = makeFakeCtx({
      sessions: [],
      userExists: false,
    })

    const result = await purgeUserAccount(
      ctx as never,
      components,
      'user_gone' as GenericId<'users'>,
      { clearDesktopRequests: false },
    )

    expect(result).toEqual({ deleted: true, revokedSessions: 0, revokedGrants: 0 })
    expect(calls.map((c) => c.ref)).toEqual(['auth.public.listSessions'])
    expect(deletedRows).toEqual([])
  })

  test('accountDeletionApi gates deleteAccount when disabled and rejects unauthenticated callers', async () => {
    const components = makeComponents(true)
    const disabledApi = accountDeletionApi(components, { enabled: false })
    const { ctx: disabledCtx, calls: disabledCalls } = makeFakeCtx({ userId: 'user_1' })

    await expect(handlerOf(disabledApi.deleteAccount)(disabledCtx, {})).rejects.toThrow(
      'Account deletion is unavailable.',
    )
    expect(disabledCalls).toHaveLength(0)

    const enabledApi = accountDeletionApi(components, { enabled: true })
    const { ctx: anonCtx } = makeFakeCtx({ userId: null })
    await expect(handlerOf(enabledApi.deleteAccount)(anonCtx, {})).rejects.toThrow(
      'Sign in required',
    )
  })

  test('accountDeletionApi rejects raw Convex components proxy at setup time', () => {
    const rawProxy = new Proxy({}, { get: () => ({}) }) as never
    expect(() => accountDeletionApi(rawProxy)).toThrow('plain object of installed components')
  })

  test('accountDeletionApi purgeAccount runs full cleanup for a given userId', async () => {
    const components = makeComponents(true)
    const api = accountDeletionApi(components)
    const { ctx, deletedRows } = makeFakeCtx({
      sessions: [{ sessionId: 'sess_a' }],
      grants: [{ _id: 'grant_a' }],
      userExists: true,
    })

    const res = await handlerOf<{ userId: string }>(api.purgeAccount)(ctx, { userId: 'user_99' })
    expect(res).toEqual({ deleted: true, revokedSessions: 1, revokedGrants: 1 })
    expect(deletedRows).toEqual([{ table: 'users', id: 'user_99' }])
  })
})
