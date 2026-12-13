import { expect, type Locator, type TestApp } from 'one/test'

// On hosted pages, the first interaction or a route change can require a JavaScript download.
export async function expectEventually(app: TestApp, element: Locator) {
  for (let attempt = 0; attempt < 50 && !(await element.count()); attempt++) {
    await app.clock.advance(100)
  }
  await expect(element).toExist()
}
