import { expect, test } from '@playwright/test'

const message =
  'Không thể đăng nhập bằng Google với tài khoản này. Vui lòng sử dụng phương thức đăng nhập ban đầu hoặc liên hệ bộ phận hỗ trợ.'
const user = {
  id: '1',
  email: 'mock@example.com',
  fullName: 'Mock Patient',
  role: 'PATIENT',
  status: 'ACTIVE',
}

test.beforeEach(async ({ page }) => {
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.google = { accounts: { id: {
        initialize(options) { this.callback = options.callback },
        renderButton(container) {
          const button = document.createElement('button');
          button.textContent = 'Mock Google';
          button.onclick = () => this.callback({ credential: 'mock-credential' });
          container.append(button);
        }
      } } };`,
    }),
  )
})

for (const path of ['/login', '/register']) {
  for (const code of [
    'GOOGLE_ACCOUNT_LINK_REQUIRED',
    'GOOGLE_ACCOUNT_MISMATCH',
    'GOOGLE_ACCOUNT_CONFLICT',
  ]) {
    test(`MOCK — ${path} rejects ${code} without a session or redirect`, async ({
      page,
    }) => {
      let meRequests = 0
      await page.route('**/api/v1/**', async (route) => {
        if (new URL(route.request().url()).pathname === '/api/v1/auth/me')
          meRequests++
        await route.fulfill({
          status: 409,
          json: {
            code,
            detail: 'INTERNAL ACCOUNT DATA',
            accessToken: 'untrusted',
          },
        })
      })
      await page.goto(path)
      await page.getByRole('button', { name: 'Mock Google' }).click()
      await expect(page.getByRole('alert')).toContainText(message)
      await expect(page.getByText('INTERNAL ACCOUNT DATA')).toHaveCount(0)
      await expect(page).toHaveURL(new RegExp(`${path}$`))
      await expect(page.locator('input[type="email"]')).toBeEnabled()
      expect(meRequests).toBe(0)
      expect(
        await page.evaluate(() =>
          [
            ...Object.values(localStorage),
            ...Object.values(sessionStorage),
          ].some((value) => value.includes('untrusted')),
        ),
      ).toBe(false)
      await page.goto('/appointments')
      await expect(page).toHaveURL(/\/login$/)
    })
  }
}

test('MOCK — Google success establishes a session only after /me', async ({
  page,
}) => {
  let meRequests = 0
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/auth/google') {
      expect(route.request().postDataJSON()).toEqual({
        idToken: 'mock-credential',
      })
      await route.fulfill({
        json: {
          data: {
            accessToken: 'mock-token',
            tokenType: 'Bearer',
            expiresIn: 1800,
            user,
          },
        },
      })
    } else if (path === '/api/v1/auth/me') {
      meRequests++
      expect(route.request().headers().authorization).toBe('Bearer mock-token')
      await route.fulfill({ json: { data: user } })
    } else {
      await route.fulfill({ json: { data: [] } })
    }
  })
  await page.goto('/login')
  await page.getByRole('button', { name: 'Mock Google' }).click()
  await expect(page).not.toHaveURL(/\/login$/)
  expect(meRequests).toBe(1)
})
