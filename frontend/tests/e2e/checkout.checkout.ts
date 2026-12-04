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

  // FE-CO10 & FE-CO11 + FE-PAY05/07/08: Positive-deposit AWAITING_PAYMENT panel + countdown + local SVG QR (MOCK clearly labeled)
  await expect(page).toHaveURL(/\/booking\/checkout\/\d+$/)
  const checkoutUrl = new URL(page.url()).pathname
  await expect(
    page.getByRole('heading', { name: 'Đang giữ chỗ — Thanh toán đặt cọc' }),
  ).toBeVisible()
  await expect(page.getByRole('timer')).toContainText(/09:|10:00/)
  await expect(page.getByTestId('payment-qr-surface')).toBeVisible()
  await expect(
    page.getByText('Thanh toán mô phỏng', { exact: true }).first(),
  ).toBeVisible()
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

test('MOCK ONLY — S4-05-B QR Payment Experience, Provider States, Return URL Verification, /payments RBAC, Reconciliation & 320px/Dark Mode (FE-PAY04–FE-PAY18)', async ({
  page,
}) => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  const externalQrRequests: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (
      msg.type() === 'error' &&
      !/^Failed to load resource:/.test(msg.text())
    ) {
      consoleErrors.push(msg.text())
    }
  })
  page.on('request', (req) => {
    const url = req.url()
    if (!url.startsWith('http://127.0.0.1:') && !url.startsWith('data:')) {
      externalQrRequests.push(url)
    }
  })

  await page.goto('/login')
  await page
    .getByRole('heading', { name: 'Chào mừng trở lại', level: 1 })
    .waitFor()

  // ==================== FE-PAY07, FE-PAY08, FE-PAY14, FE-PAY15: PATIENT /payments & Detail States ====================
  await establishMockSession(page, 'PATIENT', '50')
  await navigate(page, '/payments')
  await expect(
    page.getByRole('heading', { name: 'Thanh toán', level: 1 }),
  ).toBeVisible()
  await expect(page.getByText('Đơn #100001')).toBeVisible()
  // Patient 50 must NOT see Patient 51's payment (#100011)
  await expect(page.getByText('Đơn #100011')).toHaveCount(0)

  // Filter by status=PAID
  await page.locator('#payment-status-filter').selectOption('PAID')
  await expect(page.getByText('Đơn #100003')).toBeVisible()
  await expect(page.getByText('Đơn #100001')).toHaveCount(0)
  await page.getByRole('button', { name: 'Xóa lọc' }).click()
  await expect(page.getByText('Đơn #100001')).toBeVisible()

  // FE-PAY14: Untrusted return URL query params (?status=PAID&code=00&success=true) must NEVER mark PENDING payment as PAID!
  await navigate(page, '/payments/101?status=PAID&code=00&success=true')
  await expect(
    page.getByRole('heading', { name: 'Giao dịch #100001', level: 1 }),
  ).toBeVisible()
  await expect(page.getByTestId('payment-qr-surface')).toBeVisible()
  await expect(page.getByText('Đã thanh toán tiền đặt cọc')).toHaveCount(0)
  // MOCK clearly labeled, no fake paid button
  await expect(
    page.getByText('Thanh toán mô phỏng', { exact: true }).first(),
  ).toBeVisible()

  // FE-PAY07: PAYOS provider (#102) renders local SVG QR + safe HTTPS payOS link
  await navigate(page, '/payments/102')
  await expect(page.getByTestId('payment-qr-surface')).toBeVisible()
  const payosLink = page.getByRole('link', {
    name: /Mở trang thanh toán payOS/,
  })
  await expect(payosLink).toHaveAttribute(
    'href',
    'https://pay.payos.vn/web/synthetic-order-100002',
  )

  // FE-PAY06: Provider preparation states (NEW #104, IN_FLIGHT #105), UNKNOWN (#106), FAILED (#107)
  await navigate(page, '/payments/104')
  await expect(
    page.getByText('Đang tạo yêu cầu thanh toán').first(),
  ).toBeVisible()
  await expect(page.getByTestId('payment-qr-surface')).toHaveCount(0)

  await navigate(page, '/payments/105')
  await expect(
    page.getByText('Đang tạo yêu cầu thanh toán').first(),
  ).toBeVisible()
  await expect(page.getByTestId('payment-qr-surface')).toHaveCount(0)

  await navigate(page, '/payments/106')
  await expect(
    page.getByText('Đang xác minh trạng thái thanh toán').first(),
  ).toBeVisible()
  await expect(page.getByTestId('payment-qr-surface')).toHaveCount(0)

  await navigate(page, '/payments/107')
  await expect(
    page.getByText('Không thể khởi tạo mã QR từ cổng thanh toán'),
  ).toBeVisible()
  await expect(page.getByTestId('payment-qr-surface')).toHaveCount(0)

  // FE-PAY12: Verified PAID + appointmentStatus PENDING (#103) -> paid deposit, awaiting receptionist confirmation (NOT confirmed!)
  await navigate(page, '/payments/103')
  await expect(page.getByText('Đã thanh toán tiền đặt cọc')).toBeVisible()
  await expect(
    page.getByText(/Lịch khám đang chờ lễ tân xác nhận/),
  ).toBeVisible()
  await expect(page.getByTestId('payment-qr-surface')).toHaveCount(0)

  // FE-PAY13: Late payment + CANCELLED (#108) -> hides QR, shows reconciliation warning, does not revive or promise refund
  await navigate(page, '/payments/108')
  await expect(page.getByTestId('payment-qr-surface')).toHaveCount(0)
  await expect(
    page.getByText(/Thanh toán sau khi phiên giữ chỗ đã hết hạn/).first(),
  ).toBeVisible()
  await expect(page.getByText(/không tự xác nhận hoàn tiền/)).toBeVisible()

  // FE-PAY13: Wrong amount PENDING (#109) -> hides QR, does not report paid
  await navigate(page, '/payments/109')
  await expect(page.getByTestId('payment-qr-surface')).toHaveCount(0)
  await expect(page.getByText('Đã thanh toán tiền đặt cọc')).toHaveCount(0)
  await expect(
    page.getByText(/Hệ thống chưa xác nhận thanh toán thành công/),
  ).toBeVisible()

  // FE-PAY13: Overpayment PAID + reviewReason (#110) -> keeps deposit PAID + shows separate discrepancy warning
  await navigate(page, '/payments/110')
  await expect(page.getByText('Đã thanh toán tiền đặt cọc')).toBeVisible()
  await expect(page.getByText(/Cần đối soát giao dịch:/)).toBeVisible()

  // PATIENT cannot access another patient's payment (#111 -> 404 alert)
  await navigate(page, '/payments/111')
  await expect(page.getByRole('alert')).toContainText(
    'Không tìm thấy thông tin thanh toán tương ứng',
  )

  // ==================== FE-PAY16: RBAC — DOCTOR denied, RECEPTIONIST read-only, ADMIN reconciliation ====================
  await establishMockSession(page, 'DOCTOR', '10')
  await navigate(page, '/payments')
  await expect(page).toHaveURL(/\/forbidden$/)
  await navigate(page, '/payments/101')
  await expect(page).toHaveURL(/\/forbidden$/)

  await establishMockSession(page, 'RECEPTIONIST', '20')
  await navigate(page, '/payments')
  await expect(page.getByText('Đơn #100011')).toBeVisible()
  await navigate(page, '/payments/101')
  await expect(
    page.getByRole('heading', { name: 'Giao dịch #100001', level: 1 }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Yêu cầu đối soát' }),
  ).toHaveCount(0)

  await establishMockSession(page, 'ADMIN', '1')
  await navigate(page, '/payments/101')
  await page.getByRole('button', { name: 'Yêu cầu đối soát' }).click()
  await expect(
    page.getByRole('heading', { name: 'Xác nhận gửi yêu cầu đối soát' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Xác nhận gửi đối soát' }).click()
  await expect(
    page.getByText(/đã được máy chủ tiếp nhận \(HTTP 202\)/),
  ).toBeVisible()
  // HTTP 202 must NEVER mark payment PAID client-side!
  await expect(page.getByText('Đã thanh toán tiền đặt cọc')).toHaveCount(0)

  // ==================== FE-PAY18: 320px Responsive & Dark Mode (White QR quiet zone preserved!) ====================
  await page.setViewportSize({ width: 320, height: 700 })
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  const qrBg = await page
    .getByTestId('payment-qr-surface')
    .evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(qrBg).toBe('rgb(255, 255, 255)')
  const detailOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(detailOverflow).toBeLessThanOrEqual(2)

  await navigate(page, '/payments')
  await page.getByText('Đơn #100001').waitFor({ state: 'visible' })
  const listOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(listOverflow).toBeLessThanOrEqual(2)

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.evaluate(() => document.documentElement.classList.remove('dark'))

  // Zero external QR API calls, zero runtime errors
  expect(externalQrRequests).toEqual([])
  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})
