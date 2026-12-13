import { expect, open, test } from 'one/test'
import { authenticationEnabled } from '@disposabl/kit/features'
import project from '../../../disposabl.json'
import { expectFirstSelection } from './startup'

for (const path of [
  '/sign-up',
  '/sign-in',
  '/signup',
  '/signin',
  '/login',
  '/get-started',
] as const) {
  test(
    path + ' opens the correct account dialog over the homepage',
    async () => {
      const app = await open(path)
      const account = app.getByRole('heading', { name: 'Continue to ' + project.name })
      if (!authenticationEnabled) {
        await expect(account).toHaveCount(0)
        await expect(app.getByRole('heading', { name: 'Your app is running' })).toExist()
        return
      }
      await expect(account).toExist()
      await expect(app.getByText('Loading sign-in options…')).toHaveCount(0)
      await expect(app.getByText('Checking session…')).toHaveCount(0)
      const signup = ['/sign-up', '/signup', '/get-started'].includes(path)
      const create = app.getByRole('button', { name: 'Create an account' })
      const login = app.getByRole('button', { name: 'Back to sign in' })
      await expect(app.getByRole('link', { name: 'Privacy Policy' })).toExist()
      await expect(app.getByRole('link', { name: 'Terms of Use' })).toExist()
      if (signup) {
        await login.tap()
        await expectFirstSelection(app, create)
      }
      await expect(app.getByRole('button', { name: 'Continue' })).toExist()
      await create.tap()
      await expectFirstSelection(app, login)
      await expect(app.getByText('At least 8 characters')).toExist()
      await expect(app.getByRole('button', { name: 'Create account' })).toExist()
      await login.tap()
      await expect(create).toExist()
      await app.getByRole('button', { name: 'Close' }).tap()
      await expect(app.getByRole('heading', { name: 'Your app is running' })).toExist()
    },
    { targets: ['web'] },
  )
}

for (const [path, name] of [
  ['/legal/privacy', 'Privacy Policy'],
  ['/legal/terms-of-use', 'Terms of Use'],
] as const) {
  test(
    path + ' shows the policy and a link back to the app',
    async () => {
      const app = await open(path)
      await expect(app.getByRole('heading', { name })).toExist()
      await expect(app.getByRole('link', { name: project.name })).toExist()
    },
    { targets: ['web'] },
  )
}

test(
  'embedded web hides account links and mobile opens the configured sign-in form',
  async () => {
    const app = await open('/')
    await app.clock.settle()
    const signIn = app.getByRole('button', { name: 'Sign in' })
    // One's default headless target is a frame. The iOS bundle uses the native sheet.
    await expect(app.getByRole('link', { name: 'Sign in' })).toHaveCount(0)
    if (!(await signIn.count())) {
      await expect(app.getByRole('heading', { name: 'Open your website' })).toExist()
      return
    }
    expect(authenticationEnabled && !!process.env.VITE_CONVEX_URL).toBe(true)
    await signIn.tap()
    await app.clock.settle()
    await expect(app.getByText('Username')).toExist()
    await expect(app.getByText('Password')).toExist()
    await app.getByRole('button', { name: 'Create an account' }).tap()
    await app.clock.settle()
    await expect(app.getByRole('button', { name: 'Create account' })).toExist()
  },
  { targets: ['headless', 'ios'] },
)

test(
  'the homepage only links to accounts when connected',
  async () => {
    const app = await open('/')
    const links = authenticationEnabled && process.env.VITE_CONVEX_URL ? 1 : 0
    await expect(app.getByRole('link', { name: 'Sign in' })).toHaveCount(links)
    await expect(app.getByRole('link', { name: 'Get started' })).toHaveCount(links)
  },
  { targets: ['web'] },
)
