import { expect, open, test } from 'one/test'
import { authenticationEnabled } from '@disposabl/kit/features'
import project from '../../../disposabl.json'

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
        await expect(app.getByRole('button', { name: 'Count 0' })).toExist()
        return
      }
      await expect(account).toExist()
      const signup = ['/sign-up', '/signup', '/get-started'].includes(path)
      const create = app.getByRole('button', { name: 'Create an account' })
      const login = app.getByRole('button', { name: 'Back to sign in' })
      await expect(app.getByRole('link', { name: 'Privacy Policy' })).toExist()
      await expect(app.getByRole('link', { name: 'Terms of Use' })).toExist()
      if (signup) await login.tap()
      await expect(app.getByRole('button', { name: 'Continue' })).toExist()
      await create.tap()
      await expect(app.getByText('At least 15 characters')).toExist()
      await expect(app.getByRole('button', { name: 'Create account' })).toExist()
      await login.tap()
      await expect(create).toExist()
      await app.getByRole('button', { name: 'Close' }).tap()
      await expect(app.getByRole('button', { name: 'Count 0' })).toExist()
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
  'mobile opens username sign-in by default',
  async () => {
    const app = await open('/')
    const signIn = app.getByRole('button', { name: 'Sign in' })
    if (!authenticationEnabled) {
      await expect(signIn).toHaveCount(0)
      return
    }
    if (await signIn.count()) await signIn.tap()
    else {
      await expect(app.getByRole('link', { name: 'Sign in' })).toExist()
      return
    }
    await expect(app.getByText('Username')).toExist()
    await expect(app.getByText('Password')).toExist()
    await app.getByRole('button', { name: 'Create an account' }).tap()
    await expect(app.getByRole('button', { name: 'Create account' })).toExist()
  },
  { targets: ['headless', 'ios'] },
)
