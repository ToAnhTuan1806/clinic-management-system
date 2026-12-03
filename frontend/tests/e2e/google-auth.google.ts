import { expect, test, type Page, type Route } from '@playwright/test'

const conflictMessage =
  'Không thể đăng nhập bằng Google với tài khoản này. Vui lòng sử dụng phương thức đăng nhập ban đầu hoặc liên hệ bộ phận hỗ trợ.'
const user = {
  id: '1',
  email: 'mock@example.com',
  fullName: 'Mock Patient',
  role: 'PATIENT',
  status: 'ACTIVE',
}
const emptyNotifications = {
  items: [],
  page: 0,
  size: 20,
  totalItems: 0,
  totalPages: 0,
  unreadCount: 0,
}

async function mockGsiScript(
  page: Page,
  credential: string | null = 'mock-credential',
) {
  const callbackPayload =
    credential === null ? '{}' : JSON.stringify({ credential })
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.__gsiCalls = window.__gsiCalls || { init: [], render: [] };
      window.google = { accounts: { id: {
        initialize(options) {
          window.__gsiCalls.init.push(options.client_id);
          this.callback = options.callback;
        },
        renderButton(container, options) {
          window.__gsiCalls.render.push(options.text);
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = 'Mock Google';
          button.onclick = () => this.callback(${callbackPayload});
          container.append(button);
        }
      } } };`,
    }),
  )
}

async function fulfillSupportingApi(route: Route) {
  const path = new URL(route.request().url()).pathname
  if (path === '/api/v1/notifications') {
    await route.fulfill({ json: { data: emptyNotifications } })
    return
  }
  await route.fulfill({ json: { data: [] } })
}

async function assertNoTokenInStorage(page: Page, sentinel: string) {
  expect(
    await page.evaluate(
      (secret) =>
        [...Object.values(localStorage), ...Object.values(sessionStorage)].some(
          (value) => value.includes(secret),
        ),
      sentinel,
    ),
  ).toBe(false)
}

test.beforeEach(async ({ page }) => {
  await mockGsiScript(page)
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
      await expect(page.getByRole('alert')).toContainText(conflictMessage)
      await expect(page.getByText('INTERNAL ACCOUNT DATA')).toHaveCount(0)
      await expect(page).toHaveURL(new RegExp(`${path}$`))
      await expect(page.locator('input[type="email"]')).toBeEnabled()
      expect(meRequests).toBe(0)
      await assertNoTokenInStorage(page, 'untrusted')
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
      expect(route.request().headers().authorization).toBeUndefined()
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
      await fulfillSupportingApi(route)
    }
  })
  await page.goto('/login')
  await page.getByRole('button', { name: 'Mock Google' }).click()
  await expect(page).toHaveURL(/\/booking$/)
  expect(meRequests).toBe(1)
})

test('MOCK — Register page Google sign-in succeeds and redirects PATIENT to /booking', async ({
  page,
}) => {
  let meRequests = 0
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/auth/google') {
      expect(route.request().postDataJSON()).toEqual({
        idToken: 'mock-credential',
      })
      expect(route.request().headers().authorization).toBeUndefined()
      await route.fulfill({
        json: {
          data: {
            accessToken: 'register-google-token',
            tokenType: 'Bearer',
            expiresIn: 1800,
            user,
          },
        },
      })
    } else if (path === '/api/v1/auth/me') {
      meRequests++
      expect(route.request().headers().authorization).toBe(
        'Bearer register-google-token',
      )
      await route.fulfill({ json: { data: user } })
    } else {
      await fulfillSupportingApi(route)
    }
  })
  await page.goto('/register')
  await page.getByRole('button', { name: 'Mock Google' }).click()
  await expect(page).toHaveURL(/\/booking$/)
  expect(meRequests).toBe(1)
})

test('MOCK — Google SDK initializes cleanly across /login <-> /register navigation without duplicating scripts or buttons', async ({
  page,
}) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  await page.goto('/login')
  await expect(
    page.getByRole('heading', { name: 'Chào mừng trở lại' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Mock Google' })).toHaveCount(1)

  await page.getByRole('link', { name: 'Đăng ký bệnh nhân' }).click()
  await expect(page).toHaveURL(/\/register$/)
  await expect(
    page.getByRole('heading', { name: 'Tạo tài khoản bệnh nhân' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Mock Google' })).toHaveCount(1)

  await page.getByRole('link', { name: 'Đăng nhập' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(
    page.getByRole('heading', { name: 'Chào mừng trở lại' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Mock Google' })).toHaveCount(1)

  const state = await page.evaluate(() => ({
    scripts: document.querySelectorAll('#google-identity-services').length,
    calls: (
      window as unknown as {
        __gsiCalls: { init: string[]; render: string[] }
      }
    ).__gsiCalls,
  }))
  expect(state.scripts).toBe(1)
  expect(state.calls.init).toEqual([
    'mock-client.apps.googleusercontent.com',
    'mock-client.apps.googleusercontent.com',
    'mock-client.apps.googleusercontent.com',
  ])
  expect(state.calls.render).toEqual([
    'continue_with',
    'signup_with',
    'continue_with',
  ])
  expect(pageErrors).toEqual([])
})

test('MOCK — Google SDK load failure hides button cleanly and preserves LOCAL login', async ({
  page,
}) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.unroute('https://accounts.google.com/gsi/client')
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.abort('failed'),
  )
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/auth/login') {
      await route.fulfill({
        json: {
          data: {
            accessToken: 'local-token',
            tokenType: 'Bearer',
            expiresIn: 1800,
            user,
          },
        },
      })
    } else if (path === '/api/v1/auth/me') {
      await route.fulfill({ json: { data: user } })
    } else {
      await fulfillSupportingApi(route)
    }
  })

  await page.goto('/login')
  await expect(page.getByLabel('Đăng nhập bằng Google')).toHaveCount(0)

  // Navigating to /register after a failed script load must not hang or leak stale script tags.
  await page.getByRole('link', { name: 'Đăng ký bệnh nhân' }).click()
  await expect(page).toHaveURL(/\/register$/)
  await expect(
    page.getByRole('heading', { name: 'Tạo tài khoản bệnh nhân' }),
  ).toBeVisible()
  await expect(page.getByLabel('Đăng nhập bằng Google')).toHaveCount(0)

  await page.getByRole('link', { name: 'Đăng nhập' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(
    page.getByRole('heading', { name: 'Chào mừng trở lại' }),
  ).toBeVisible()
  await page.getByLabel('Email').fill('mock@example.com')
  await page.getByLabel('Mật khẩu', { exact: true }).fill('StrongPassword123!')
  await page.getByRole('button', { name: 'Đăng nhập' }).click()
  await expect(page).toHaveURL(/\/booking$/)
  expect(pageErrors).toEqual([])
})

test('MOCK — Unavailable window.google.accounts.id hides Google button cleanly across routes', async ({
  page,
}) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.unroute('https://accounts.google.com/gsi/client')
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: '/* SDK global missing */',
    }),
  )

  await page.goto('/login')
  await expect(page.getByLabel('Đăng nhập bằng Google')).toHaveCount(0)

  await page.getByRole('link', { name: 'Đăng ký bệnh nhân' }).click()
  await expect(page).toHaveURL(/\/register$/)
  await expect(page.getByLabel('Đăng nhập bằng Google')).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

test('MOCK — Google callback without credential shows error and sends no API request', async ({
  page,
}) => {
  let apiCalls = 0
  await page.unroute('https://accounts.google.com/gsi/client')
  await mockGsiScript(page, null)
  await page.route('**/api/v1/**', async (route) => {
    apiCalls++
    await route.abort('failed')
  })

  await page.goto('/login')
  await page.getByRole('button', { name: 'Mock Google' }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Không nhận được mã xác thực từ Google. Vui lòng thử lại.',
  )
  await expect(page).toHaveURL(/\/login$/)
  expect(apiCalls).toBe(0)
})

for (const scenario of [
  {
    name: '400 VALIDATION_FAILED',
    status: 400,
    code: 'VALIDATION_FAILED',
    expected: 'Thông tin chưa hợp lệ. Vui lòng kiểm tra các trường và thử lại.',
  },
  {
    name: '401 INVALID_GOOGLE_TOKEN',
    status: 401,
    code: 'INVALID_GOOGLE_TOKEN',
    expected:
      'Phiên xác thực Google không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.',
  },
  {
    name: '403 GOOGLE_LOGIN_NOT_ALLOWED',
    status: 403,
    code: 'GOOGLE_LOGIN_NOT_ALLOWED',
    expected:
      'Đăng nhập bằng Google chỉ hỗ trợ tài khoản bệnh nhân. Nhân sự vui lòng đăng nhập bằng email và mật khẩu.',
  },
  {
    name: '429 RATE_LIMIT_EXCEEDED',
    status: 429,
    code: 'RATE_LIMIT_EXCEEDED',
    expected: 'Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau.',
  },
  {
    name: '503 GOOGLE_AUTH_NOT_CONFIGURED',
    status: 503,
    code: 'GOOGLE_AUTH_NOT_CONFIGURED',
    expected:
      'Tính năng đăng nhập bằng Google chưa được cấu hình trên máy chủ.',
  },
]) {
  test(`MOCK — /login handles backend ${scenario.name} safely without session or redirect`, async ({
    page,
  }) => {
    let meRequests = 0
    await page.route('**/api/v1/**', async (route) => {
      if (new URL(route.request().url()).pathname === '/api/v1/auth/me')
        meRequests++
      await route.fulfill({
        status: scenario.status,
        contentType: 'application/problem+json',
        json: {
          status: scenario.status,
          code: scenario.code,
          detail: 'SENSITIVE_BACKEND_ERROR_DETAIL',
          accessToken: 'untrusted-token',
        },
      })
    })

    await page.goto('/login')
    await page.getByRole('button', { name: 'Mock Google' }).click()
    await expect(page.getByRole('alert')).toContainText(scenario.expected)
    await expect(page.getByText('SENSITIVE_BACKEND_ERROR_DETAIL')).toHaveCount(
      0,
    )
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.locator('input[type="email"]')).toBeEnabled()
    expect(meRequests).toBe(0)
    await assertNoTokenInStorage(page, 'untrusted-token')
  })
}

test('MOCK — /login handles network error on Google sign-in without session or redirect', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/google', (route) => route.abort('failed'))

  await page.goto('/login')
  await page.getByRole('button', { name: 'Mock Google' }).click()
  await expect(page.getByRole('alert')).toContainText('Kiểm tra mạng')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.locator('input[type="email"]')).toBeEnabled()
})

test('MOCK — Google sign-in shows loading state and prevents duplicate in-flight requests', async ({
  page,
}) => {
  let googleCalls = 0
  let releaseGoogle!: () => void
  const gate = new Promise<void>((resolve) => {
    releaseGoogle = resolve
  })

  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/auth/google') {
      googleCalls++
      await gate
      await route.fulfill({
        json: {
          data: {
            accessToken: 'dedup-token',
            tokenType: 'Bearer',
            expiresIn: 1800,
            user,
          },
        },
      })
    } else if (path === '/api/v1/auth/me') {
      await route.fulfill({ json: { data: user } })
    } else {
      await fulfillSupportingApi(route)
    }
  })

  await page.goto('/login')
  await page.getByRole('button', { name: 'Mock Google' }).click()

  await expect(page.locator('form')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('input[type="email"]')).toBeDisabled()
  await expect(page.getByLabel('Đăng nhập bằng Google')).toHaveClass(
    /pointer-events-none/,
  )

  // Fire a second credential callback while the first request is in flight.
  await page.evaluate(() => {
    const gsi = window.google?.accounts?.id as unknown as {
      callback?: (response: { credential: string }) => void
    }
    gsi?.callback?.({ credential: 'duplicate-credential' })
  })

  expect(googleCalls).toBe(1)
  releaseGoogle()
  await expect(page).toHaveURL(/\/booking$/)
  expect(googleCalls).toBe(1)
})

test('MOCK — Failed /me after Google 200 clears candidate token and blocks protected routes', async ({
  page,
}) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/auth/google') {
      await route.fulfill({
        json: {
          data: {
            accessToken: 'aborted-candidate-token',
            tokenType: 'Bearer',
            expiresIn: 1800,
            user,
          },
        },
      })
    } else if (path === '/api/v1/auth/me') {
      await route.fulfill({
        status: 401,
        contentType: 'application/problem+json',
        json: { status: 401, code: 'INVALID_ACCESS_TOKEN' },
      })
    } else {
      await fulfillSupportingApi(route)
    }
  })

  await page.goto('/login')
  await page.getByRole('button', { name: 'Mock Google' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page).toHaveURL(/\/login$/)
  await assertNoTokenInStorage(page, 'aborted-candidate-token')
  await page.goto('/appointments')
  await expect(page).toHaveURL(/\/login$/)
})
