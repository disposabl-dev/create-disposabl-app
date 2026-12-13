import { expect, open, test } from 'one/test'
import { afterLogin, loginForConsent } from '../components/loginRedirect'

test(
  'consent needs a connection request',
  async () => {
    const app = await open('/connect')
    await expect(app.getByText('No connection request')).toExist()
    await expect(app.getByRole('button', { name: 'Allow access' })).toHaveCount(0)
  },
  { targets: ['web'] },
)

test('sign-in returns to the original consent request', async () => {
  const request = 'mcp_req_a-B_3'
  const login = loginForConsent(request)
  expect(login).toBe('/login?redirectTo=%2Fconnect%3Frequest%3Dmcp_req_a-B_3')
  expect(afterLogin(decodeURIComponent(login.split('=')[1]))).toBe('/connect?request=mcp_req_a-B_3')
})

test('sign-in rejects external and unrelated return paths', async () => {
  for (const path of [
    null,
    'https://example.com',
    '//example.com',
    '/login',
    '/connect?request=x&next=y',
  ]) {
    expect(afterLogin(path)).toBe('/')
  }
})
