import { expect, type Locator, type TestApp } from 'one/test'

// A remote static page can accept a tap before its JavaScript finishes downloading.
export async function expectFirstSelection(app: TestApp, selection: Locator) {
  for (let attempt = 0; attempt < 50 && !(await selection.count()); attempt++) {
    await app.clock.advance(100)
  }
  await expect(selection).toExist()
}
