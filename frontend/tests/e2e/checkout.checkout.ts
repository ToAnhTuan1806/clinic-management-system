import { expect, test, type Page } from '@playwright/test'

async function establishMockSession(
  page: Page,
  role: 'ADMIN' | 'RECEPTIONIST' | 'DOCTOR' | 'PATIENT',
  id = '50',
) {
  await page.evaluate(
    async ({ nextRole, nextId }) => {
      // @ts-expect-error Vite serves DEV-only module directly.
      const store = await import('/src/auth/session-store.ts')
      store.establishSession(store.beginAuthentication(), crypto.randomUUID(), {
        id: nextId,
        fullName: `Synthetic ${nextRole}`,
        email: `${nextRole.toLowerCase()}@example.invalid`,
        role: nextRole,
      })
    },
    { nextRole: role, nextId: id },
  )
}

async function navigate(page: Page, path: string) {
  await page.evaluate((target) => {
    history.pushState(null, '', target)
    dispatchEvent(new PopStateEvent('popstate'))
  }, path)
}

function getTomorrowVnDate(): string {
  const now = new Date(Date.now() + 7 * 3600_000 + 24 * 3600_000)
  return now.toISOString().slice(0, 10)
}

test('MOCK ONLY — S4-04-B Service Booking Wizard, Zero/Positive Deposit, Recovery, Expiration, Errors, RBAC & Responsive (FE-CO02–FE-CO18)', async ({
  page,
}) => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (
      msg.type() === 'error' &&
      !/^Failed to load resource:/.test(msg.text())
    ) {
      consoleErrors.push(msg.text())
    }
  })

  const tomorrow = getTomorrowVnDate()

  await page.goto('/login')
  await page
    .getByRole('heading', { name: 'Chào mừng trở lại', level: 1 })
    .waitFor()

  // ==================== FE-CO02, FE-CO04–08, FE-CO10, FE-CO11, FE-CO12, FE-CO13 ====================
  await establishMockSession(page, 'PATIENT', '50')
  await expect(page).toHaveURL(/\/booking$/)
  await expect(
    page.getByText('DEMO · CHECKOUT MOCK', { exact: true }),
  ).toBeVisible()

  // FE-CO06 & FE-CO07: Select 60-min service first -> doctor 1 only has 30-min slots -> duration mismatch empty state
  const screeningCard = page.getByRole('listitem').filter({
    has: page.getByText('FULL_SCREENING_60', { exact: true }),
  })
  await screeningCard.getByRole('button', { name: 'Chọn dịch vụ này' }).click()
  await page
    .getByRole('listitem')
    .filter({ has: page.getByText('DEMO · Bác sĩ 01', { exact: true }) })
    .getByRole('button', { name: 'Chọn bác sĩ' })
    .click()
  await page.locator('#checkout-date').fill(tomorrow)
  await expect(
    page.getByText('Không có khung giờ 60 phút phù hợp'),
  ).toBeVisible()

  // FE-CO07: Go back to Step 1, search & select 30-min positive-deposit service (resets doctor/slot)
  await page.getByRole('button', { name: /Dịch vụ khám/ }).click()
  await page.locator('#checkout-service-search').fill('GENERAL_CHECKUP')
  await page.getByRole('button', { name: 'Tìm', exact: true }).click()
  const generalCard = page.getByRole('listitem').filter({
    has: page.getByText('GENERAL_CHECKUP', { exact: true }),
  })
  await expect(
    generalCard.getByText('300.000 ₫', { exact: true }),
  ).toBeVisible()
  await expect(generalCard.getByText('50.000 ₫', { exact: true })).toBeVisible()
  await expect(
    generalCard.getByText('250.000 ₫', { exact: true }),
  ).toBeVisible()
  await generalCard.getByRole('button', { name: 'Chọn dịch vụ này' }).click()

  // Step 2: Specialty-filtered active doctor
  await page
    .getByRole('listitem')
    .filter({ has: page.getByText('DEMO · Bác sĩ 01', { exact: true }) })
    .getByRole('button', { name: 'Chọn bác sĩ' })
    .click()

  // Step 3: Select tomorrow 30-min slot
  await page.locator('#checkout-date').fill(tomorrow)
  const firstSlotBtn = page
    .getByRole('button', { name: /\d{2}:\d{2}\s*-\s*\d{2}:\d{2}/ })
    .first()
  await firstSlotBtn.waitFor({ state: 'visible', timeout: 10000 })
  await firstSlotBtn.click()

  // Step 4: PATIENT must NOT see patient selection input (FE-CO02)
  await expect(page.locator('#checkout-patient-select')).toHaveCount(0)
  await expect(page.getByText('300.000 ₫', { exact: true })).toBeVisible()
  await expect(page.getByText('50.000 ₫', { exact: true })).toBeVisible()
  await expect(page.getByText('250.000 ₫', { exact: true })).toBeVisible()

  // FE-CO15: SLOT_ALREADY_BOOKED returns user to Step 3 and refreshes slots
  await page.evaluate(() => {
    window.__checkoutMockFault = 'SLOT_ALREADY_BOOKED'
  })
  await page
    .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
    .click()
  await expect(page.getByRole('alert')).toContainText(
    'Khung giờ này vừa có người khác đặt hoặc giữ chỗ',
  )
  await expect(page.locator('#checkout-date')).toBeVisible()
  await page.evaluate(() => {
    window.__checkoutMockFault = 0
  })

  // Select slot again and test FE-CO14 double-submit gate
  await page
    .getByRole('button', { name: /\d{2}:\d{2}\s*-\s*\d{2}:\d{2}/ })
    .first()
    .click()
  await page.evaluate(() => {
    let release!: () => void
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    window.__checkoutMockGate = { wait, calls: 0 }
    ;(
      window as unknown as { __releaseCheckout: () => void }
    ).__releaseCheckout = release
  })
  await page
    .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
    .click()
  await expect(
    page.getByRole('button', { name: 'Đang tạo yêu cầu đặt lịch...' }),
  ).toBeDisabled()
  await expect
    .poll(() => page.evaluate(() => window.__checkoutMockGate?.calls ?? 0))
    .toBe(1)
  await page.evaluate(() => {
    ;(
      window as unknown as { __releaseCheckout: () => void }
    ).__releaseCheckout()
    delete window.__checkoutMockGate
  })

  // FE-CO10 & FE-CO11: Positive-deposit AWAITING_PAYMENT panel + countdown (NO fake QR/paid button)
  await expect(page).toHaveURL(/\/booking\/checkout\/\d+$/)
  const checkoutUrl = new URL(page.url()).pathname
  await expect(
    page.getByRole('heading', { name: 'Đang giữ chỗ — Chờ thanh toán' }),
  ).toBeVisible()
  await expect(page.getByRole('timer')).toContainText(/09:|10:00/)
  await expect(page.getByText('Hướng dẫn thanh toán (S4-05):')).toBeVisible()
  // No sensitive financial data in localStorage/sessionStorage
  const storageKeys = await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
  }))
  expect(storageKeys.session).toEqual([])
  expect(storageKeys.local.every((k) => k === 'clinic-theme')).toBe(true)

  // FE-CO12: Recovery via GET /booking/checkout/:id after advancing 2 minutes (no hold extension, no re-POST)
  await page.evaluate(() => {
    window.__checkoutMockTimeOffsetMs = 2 * 60_000
  })
  await navigate(page, '/appointments')
  await expect(page).toHaveURL(/\/appointments$/)
  await navigate(page, checkoutUrl)
  await expect(page.getByRole('timer')).toContainText(/07:|08:00/)

  // FE-CO13: Hold expiration transitions cleanly to CANCELLED with CTA "Chọn lại khung giờ"
  await page.evaluate(() => {
    window.__checkoutMockTimeOffsetMs = 11 * 60_000
  })
  await page.getByRole('button', { name: 'Làm mới trạng thái' }).click()
  await expect(
    page.getByRole('heading', {
      name: 'Phiên giữ chỗ đã hết hạn hoặc đã hủy',
    }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Chọn lại khung giờ' }).first(),
  ).toBeVisible()
  await page.evaluate(() => {
    window.__checkoutMockTimeOffsetMs = 0
  })

  // ==================== FE-CO09: Zero-deposit -> PENDING ====================
  await navigate(page, '/booking')
  const zeroCard = page.getByRole('listitem').filter({
    has: page.getByText('PEDIATRIC_VISIT', { exact: true }),
  })
  await expect(zeroCard.getByText('Không cần cọc')).toBeVisible()
  await zeroCard.getByRole('button', { name: 'Chọn dịch vụ này' }).click()
  await page
    .getByRole('listitem')
    .filter({ has: page.getByText('DEMO · Bác sĩ 04', { exact: true }) })
    .getByRole('button', { name: 'Chọn bác sĩ' })
    .click()
  await page.locator('#checkout-date').fill(tomorrow)
  await page
    .getByRole('button', { name: /\d{2}:\d{2}\s*-\s*\d{2}:\d{2}/ })
    .first()
    .click()
  await page.getByRole('button', { name: 'Xác nhận đặt lịch khám' }).click()
  await expect(page).toHaveURL(/\/booking\/checkout\/\d+$/)
  await expect(
    page.getByRole('heading', { name: 'Đặt lịch thành công' }),
  ).toBeVisible()
  await expect(
    page.getByText('Chờ xác nhận', { exact: true }).first(),
  ).toBeVisible()

  // ==================== FE-CO03: RECEPTIONIST Patient Selection ====================
  await establishMockSession(page, 'RECEPTIONIST', '20')
  await navigate(page, '/booking')
  await page
    .getByRole('listitem')
    .filter({ has: page.getByText('GENERAL_CHECKUP', { exact: true }) })
    .getByRole('button', { name: 'Chọn dịch vụ này' })
    .click()
  await page
    .getByRole('listitem')
    .filter({ has: page.getByText('DEMO · Bác sĩ 01', { exact: true }) })
    .getByRole('button', { name: 'Chọn bác sĩ' })
    .click()
  await page.locator('#checkout-date').fill(tomorrow)
  await page
    .getByRole('button', { name: /\d{2}:\d{2}\s*-\s*\d{2}:\d{2}/ })
    .first()
    .click()
  await expect(page.locator('#checkout-patient-select')).toBeVisible()
  await page.locator('#checkout-patient-id-input').fill('88')
  await page
    .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
    .click()
  await expect(page).toHaveURL(/\/booking\/checkout\/\d+$/)
  const recepCheckoutUrl = new URL(page.url()).pathname

  // ==================== FE-CO16 & FE-CO17: DOCTOR blocked from financial checkout ====================
  await establishMockSession(page, 'DOCTOR', '10')
  await navigate(page, '/dashboard')
  await page.getByRole('heading', { level: 1 }).waitFor()
  await navigate(page, recepCheckoutUrl)
  await expect(page).toHaveURL(/\/forbidden$/)

  // ==================== FE-CO18: Responsive 320px & Dark Mode ====================
  await establishMockSession(page, 'PATIENT', '50')
  await navigate(page, '/booking')
  await page.setViewportSize({ width: 320, height: 700 })
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(overflow).toBeLessThanOrEqual(2)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.evaluate(() => document.documentElement.classList.remove('dark'))

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})
