import { describe, expect, test } from 'bun:test'
import {
  extractEmailCode,
  mobileAuthDeepLink,
  parseMobileAuthDeepLink,
} from '../client/auth/client'
import { defaultAuthEmailFrom, emailSenderSettings, providerSettings } from '../server/auth/providers'
import { checkProvider, setupAuth, setupEmailPasswordAuth } from '../server/auth/setup'

type HandlerFn<Args = Record<string, unknown>, Res = unknown> = (
  ctx: unknown,
  args: Args,
) => Promise<Res> | Res

function handlerOf<Args = Record<string, unknown>, Res = unknown>(
  registered: unknown,
): HandlerFn<Args, Res> {
  return (registered as { _handler: HandlerFn<Args, Res> })._handler
}

function makeProxyComponent(): never {
  const proxy: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop === 'symbol') return undefined
        return proxy
      },
    },
  )
  return proxy as never
}

function makeMockCtx() {
  let called = 0
  return {
    get calls() {
      return called
    },
    runMutation: async () => {
      called += 1
      throw new Error('component mutation should not have been called')
    },
    runQuery: async () => {
      called += 1
      throw new Error('component query should not have been called')
    },
    runAction: async () => {
      called += 1
      throw new Error('component action should not have been called')
    },
  }
}

describe('email-password auth & recovery helpers', () => {
  test('extracts email codes from raw tokens, web URLs, and mobile deep links', () => {
    expect(extractEmailCode('abc_123-XYZ')).toBe('abc_123-XYZ')
    expect(extractEmailCode('  abc_123-XYZ  ')).toBe('abc_123-XYZ')
    expect(extractEmailCode('https://www.disposabl.dev/reset-password?code=tok_42')).toBe('tok_42')
    expect(extractEmailCode('disposabl://auth/validate-email?code=val%2B99&other=1')).toBe('val+99')
    expect(extractEmailCode('?code=query_only')).toBe('query_only')
    expect(extractEmailCode('')).toBe('')
  })

  test('round-trips mobile auth deep links for email verification and password reset', () => {
    const verifyUrl = mobileAuthDeepLink('validate-email', 'code_verify_1', 'disposabl')
    expect(verifyUrl).toBe('disposabl://auth/validate-email?code=code_verify_1')
    expect(parseMobileAuthDeepLink(verifyUrl, 'disposabl')).toEqual({
      flow: 'validate-email',
      code: 'code_verify_1',
    })

    const resetUrl = mobileAuthDeepLink('reset-password', 'code_reset_2', 'disposabl')
    expect(resetUrl).toBe('disposabl://auth/reset-password?code=code_reset_2')
    expect(parseMobileAuthDeepLink(resetUrl, 'disposabl')).toEqual({
      flow: 'reset-password',
      code: 'code_reset_2',
    })

    expect(parseMobileAuthDeepLink('disposabl://auth/callback?code=oauth', 'disposabl')).toBeNull()
    expect(
      parseMobileAuthDeepLink('https://www.disposabl.dev/reset-password?code=web', 'disposabl'),
    ).toBeNull()
    expect(parseMobileAuthDeepLink('disposabl://auth/reset-password', 'disposabl')).toBeNull()
    expect(parseMobileAuthDeepLink(verifyUrl, 'otherapp')).toBeNull()
  })

  test('derives Resend sender only for custom domains, explicit fallbackDomain, or AUTH_EMAIL_FROM', () => {
    expect(defaultAuthEmailFrom('https://www.disposabl.dev', 'Disposabl')).toBe(
      'Disposabl <auth@disposabl.dev>',
    )
    expect(defaultAuthEmailFrom('https://my-app.convex.site', 'My App')).toBe('')
    expect(defaultAuthEmailFrom('http://localhost:3000', 'My App')).toBe('')
    expect(defaultAuthEmailFrom('http://localhost:3000', 'Disposabl', 'disposabl.dev')).toBe(
      'Disposabl <auth@disposabl.dev>',
    )

    // Provider-owned *.convex.site without AUTH_EMAIL_FROM is NOT configured
    const unverifiedHost = emailSenderSettings(
      {
        CONVEX_SITE_URL: 'https://my-app.convex.site',
        RESEND_API_KEY: 're_live_test',
      },
      'https://my-app.convex.site',
      { appName: 'My App' },
    )
    expect(unverifiedHost).toEqual({
      apiKey: 're_live_test',
      from: '',
      configured: false,
    })

    const configured = emailSenderSettings(
      {
        CONVEX_SITE_URL: 'https://www.disposabl.dev',
        RESEND_API_KEY: 're_live_test',
      },
      'https://www.disposabl.dev',
      { appName: 'Disposabl' },
    )
    expect(configured).toEqual({
      apiKey: 're_live_test',
      from: 'Disposabl <auth@disposabl.dev>',
      configured: true,
    })

    const customFrom = emailSenderSettings(
      {
        CONVEX_SITE_URL: 'https://my-app.convex.site',
        RESEND_API_KEY: 're_live_test',
        AUTH_EMAIL_FROM: 'My App <auth@myapp.example>',
      },
      'https://my-app.convex.site',
      { appName: 'My App' },
    )
    expect(customFrom).toEqual({
      apiKey: 're_live_test',
      from: 'My App <auth@myapp.example>',
      configured: true,
    })

    expect(
      providerSettings(
        { CONVEX_SITE_URL: 'https://my-app.convex.site', RESEND_API_KEY: 're_live_test' },
        true,
      ).email,
    ).toBe(false)
    expect(
      providerSettings(
        { CONVEX_SITE_URL: 'https://www.disposabl.dev', RESEND_API_KEY: 're_live_test' },
        true,
      ).email,
    ).toBe(true)
  })

  test('setupAuth never reports email: true even when RESEND_API_KEY is present', async () => {
    const mock = makeProxyComponent()
    const api = setupAuth(
      {
        auth: mock,
        authUsername: mock,
        authPassword: mock,
        authGoogle: mock,
        authApple: mock,
      },
      { createUser: mock, onSignIn: mock },
      {
        CONVEX_SITE_URL: 'https://www.disposabl.dev',
        RESEND_API_KEY: 're_live_test',
        AUTH_EMAIL_FROM: 'App <auth@disposabl.dev>',
      },
      { enabled: true },
    )
    const providers = await handlerOf(api.providers)(makeMockCtx(), {})
    expect(providers).toMatchObject({ enabled: true, email: false })
  })

  test('setupEmailPasswordAuth gates email delivery when sender or API key is unconfigured', async () => {
    const mock = makeProxyComponent()
    const api = setupEmailPasswordAuth(
      {
        auth: mock,
        authEmail: mock,
        authPassword: mock,
        resend: mock,
        authGoogle: mock,
        authApple: mock,
      },
      { createUser: mock, onSignIn: mock },
      {
        CONVEX_SITE_URL: 'https://my-app.convex.site',
        RESEND_API_KEY: 're_live_test',
      },
      { enabled: true, appName: 'My App' },
    )

    const ctx = makeMockCtx()
    expect(await handlerOf(api.providers)(ctx, {})).toMatchObject({ enabled: true, email: false })

    const configuredApi = setupEmailPasswordAuth(
      {
        auth: mock,
        authEmail: mock,
        authPassword: mock,
        resend: mock,
        authGoogle: mock,
        authApple: mock,
      },
      { createUser: mock, onSignIn: mock },
      {
        CONVEX_SITE_URL: 'https://www.disposabl.dev',
        RESEND_API_KEY: 're_live_test',
      },
      { enabled: true, appName: 'Disposabl' },
    )
    expect(await handlerOf(configuredApi.providers)(ctx, {})).toMatchObject({
      enabled: true,
      email: true,
    })

    expect(() =>
      handlerOf(api.signUpWithEmailPassword)(ctx, { email: 'a@b.com', password: 'secret-password' }),
    ).toThrow('Email delivery is unavailable')
    expect(() =>
      handlerOf(api.startChangeEmail)(ctx, { newEmail: 'c@d.com', currentPassword: 'secret-password' }),
    ).toThrow('Email delivery is unavailable')
    expect(() =>
      handlerOf(api.startPasswordRecovery)(ctx, { email: 'a@b.com' }),
    ).toThrow('Email delivery is unavailable')
    expect(ctx.calls).toBe(0)
  })

  test('setupEmailPasswordAuth blocks all endpoints before component calls when disabled', async () => {
    const mock = makeProxyComponent()
    const api = setupEmailPasswordAuth(
      {
        auth: mock,
        authEmail: mock,
        authPassword: mock,
        resend: mock,
        authGoogle: mock,
        authApple: mock,
      },
      { createUser: mock, onSignIn: mock },
      {
        CONVEX_SITE_URL: 'https://www.disposabl.dev',
        RESEND_API_KEY: 're_live_test',
      },
      { enabled: false, appName: 'Disposabl' },
    )

    const ctx = makeMockCtx()
    expect(await handlerOf(api.providers)(ctx, {})).toMatchObject({ enabled: false, email: false })
    expect(await handlerOf(api.isAuthenticated)(ctx, {})).toBe(false)
    expect(
      await handlerOf(api.checkPasswordRecovery)(ctx, { emailCode: 'c', browserSecret: 's' }),
    ).toEqual({
      success: false,
      userError: { error: 'INVALID_CHALLENGE' },
    })

    expect(() =>
      handlerOf(api.signInWithEmailPassword)(ctx, { email: 'a@b.com', password: 'secret-password' }),
    ).toThrow('unavailable')
    expect(() =>
      handlerOf(api.completeSignUpWithEmailPassword)(ctx, { emailCode: 'c', browserSecret: 's' }),
    ).toThrow('unavailable')
    expect(() =>
      handlerOf(api.completePasswordRecovery)(ctx, {
        emailCode: 'c',
        browserSecret: 's',
        newPassword: 'new-password',
      }),
    ).toThrow('unavailable')
    expect(() => handlerOf(api.refreshSession)(ctx, { refreshToken: 'tok' })).toThrow(
      'unavailable',
    )
    expect(ctx.calls).toBe(0)

    const allow = checkProvider({ CONVEX_SITE_URL: 'https://www.disposabl.dev' }, { enabled: true })
    expect(
      await handlerOf(allow)(ctx, { method: { name: 'emailPassword', profile: {} }, userId: 'u1' }),
    ).toBeNull()

    const deny = checkProvider({ CONVEX_SITE_URL: 'https://www.disposabl.dev' }, { enabled: false })
    expect(() =>
      handlerOf(deny)(ctx, { method: { name: 'emailPassword', profile: {} }, userId: 'u1' }),
    ).toThrow('Sign-in is unavailable.')
  })
})
