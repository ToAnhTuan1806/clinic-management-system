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

test('MOCK ONLY — S4-06-B Cancellation Preview, Refund Lifecycle, Admin Reconciliation, Internal Bills/Receipts, Financial Dashboard, RBAC & 320px/Dark Mode (FE-FIN04–FE-FIN22)', async ({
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

  await page.route('**/api/v1/reports/visits*', async (route) => {
    const url = new URL(route.request().url())
    return route.fulfill({
      json: {
        data: {
          from: url.searchParams.get('from') ?? '2026-12-01',
          to: url.searchParams.get('to') ?? '2026-12-04',
          timezone: 'Asia/Ho_Chi_Minh',
          totalAppointments: 0,
          appointmentsByStatus: {
            PENDING: 0,
            CONFIRMED: 0,
            CHECKED_IN: 0,
            IN_PROGRESS: 0,
            COMPLETED: 0,
            CANCELLED: 0,
            NO_SHOW: 0,
          },
          checkedInCount: 0,
          completedCount: 0,
          uniquePatients: 0,
          dailyVisits: [],
          byDoctor: [],
          bySpecialty: [],
        },
      },
    })
  })

  await page.goto('/login')
  await page
    .getByRole('heading', { name: 'Chào mừng trở lại', level: 1 })
    .waitFor()

  // ==================== FE-FIN04–FE-FIN07, FE-FIN08, FE-FIN12, FE-FIN14: PATIENT Views ====================
  await establishMockSession(page, 'PATIENT', '50')

  // Cancellation preview on /appointments shows S4-V1 refund policy & breakdown
  await navigate(page, '/appointments')
  await page
    .getByRole('button', { name: /Hủy lịch/ })
    .first()
    .click()
  await expect(page.getByText('Dự kiến hoàn tiền (máy chủ tính)')).toBeVisible()
  await expect(page.getByText('Chính sách S4-V1')).toBeVisible()
  await expect(page.locator('#cancel-type-select')).toHaveCount(0)
  await page.getByRole('button', { name: 'Giữ lại lịch hẹn' }).click()

  // PATIENT /refunds: sees own refunds (#201..#204), does NOT see cross-owner #205, read-only detail
  await navigate(page, '/refunds')
  await expect(
    page.getByRole('heading', { name: 'Hoàn tiền', level: 1 }),
  ).toBeVisible()
  await expect(page.getByText('Hoàn tiền #201')).toBeVisible()
  await expect(page.getByText('Hoàn tiền #205')).toHaveCount(0)
  await navigate(page, '/refunds/201')
  await expect(
    page.getByRole('button', { name: 'Duyệt hoàn tiền' }),
  ).toHaveCount(0)
  await navigate(page, '/refunds/205')
  await expect(page.getByRole('alert')).toContainText(
    'Không tìm thấy bản ghi tài chính tương ứng',
  )

  // PATIENT /bills: sees own bills (#401..#404), zero-value bill #403 settled PAID without fake receipt
  await navigate(page, '/bills')
  await expect(
    page.getByRole('heading', { name: 'Hóa đơn nội bộ', level: 1 }),
  ).toBeVisible()
  await expect(page.getByText('BILL000402')).toBeVisible()
  await expect(page.getByText('BILL000405')).toHaveCount(0)
  await navigate(page, '/bills/403')
  await expect(
    page.getByText(/Hóa đơn nội bộ giá trị 0 ₫ đã hoàn tất thanh toán/),
  ).toBeVisible()

  // ==================== FE-FIN12: DOCTOR Denied All Financial Routes ====================
  await establishMockSession(page, 'DOCTOR', '10')
  await navigate(page, '/refunds')
  await expect(page).toHaveURL(/\/forbidden$/)
  await navigate(page, '/bills')
  await expect(page).toHaveURL(/\/forbidden$/)
  await navigate(page, '/reports')
  await expect(
    page.getByRole('tab', { name: 'Báo cáo tài chính' }),
  ).toHaveCount(0)

  // ==================== FE-FIN12, FE-FIN14–FE-FIN18: RECEPTIONIST Billing/Receipts & Refund Read-Only ====================
  await establishMockSession(page, 'RECEPTIONIST', '20')
  await navigate(page, '/refunds/201')
  await expect(
    page.getByRole('button', { name: 'Duyệt hoàn tiền' }),
  ).toHaveCount(0)

  // RECEPTIONIST issues DRAFT bill #401 -> ISSUED with 50k deposit allocated & 250k outstanding -> records CASH receipt
  await navigate(page, '/bills/401')
  await page.getByRole('button', { name: 'Phát hành hóa đơn nội bộ' }).click()
  await page.getByRole('button', { name: 'Xác nhận phát hành' }).click()
  await expect(page.getByText('250.000 ₫').first()).toBeVisible()
  await page.locator('#receipt-amount').fill('250000')
  await page
    .getByRole('checkbox', { name: /Tôi xác nhận phòng khám đã thực nhận/ })
    .check()
  await page.getByRole('button', { name: 'Ghi nhận phiếu thu nội bộ' }).click()
  await expect(page.getByText(/Đã ghi nhận phiếu thu nội bộ/)).toBeVisible()
  await expect(
    page.getByText('Đã thanh toán đủ', { exact: true }).first(),
  ).toBeVisible()

  // ==================== FE-FIN09–FE-FIN11, FE-FIN13, FE-FIN19–FE-FIN20: ADMIN Refunds, Reconciliation & Financial Report ====================
  await establishMockSession(page, 'ADMIN', '1')

  // ADMIN approves REQUESTED #201 -> APPROVED (explicitly NOT COMPLETED), then marks REVIEW, then records manual completion
  await navigate(page, '/refunds/201')
  await page.getByRole('button', { name: 'Duyệt hoàn tiền' }).click()
  await page.getByRole('button', { name: 'Xác nhận duyệt' }).click()
  await expect(
    page.getByText('Đã duyệt, chờ chuyển tiền', { exact: true }).first(),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Chuyển đối soát (REVIEW)' }).click()
  await page.getByRole('button', { name: 'Xác nhận chuyển REVIEW' }).click()
  await expect(
    page.getByText('Cần đối soát hoàn tiền', { exact: true }).first(),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Ghi nhận đã chuyển tiền' }).click()
  await page.locator('#refund-transfer-ref').fill('SYNTH-MANUAL-REF-991')
  await page
    .getByRole('checkbox', {
      name: /Tôi xác nhận giao dịch chuyển tiền hoàn trả đã được thực hiện/,
    })
    .check()
  await page.getByRole('button', { name: 'Xác nhận đã hoàn tiền' }).click()
  await expect(
    page.getByText('Đã hoàn tiền', { exact: true }).first(),
  ).toBeVisible()

  // ADMIN Reconciliation Queue on /payments: authoritative GET /receipts/{id}/refund-eligibility, fail-closed on GET error, 409 stale eligibility reconfirm, and manual refund creation
  await navigate(page, '/payments')
  await expect(
    page.getByRole('heading', {
      name: /Hàng đợi đối soát thanh toán & biên nhận/,
    }),
  ).toBeVisible()

  // Wait for reconciliation queue to load, then inject 500 on GET refund-eligibility -> fail-closed (no manual refund form)
  const inspectBtn = page
    .getByRole('button', { name: 'Kiểm tra & Hoàn tiền biên nhận' })
    .first()
  await expect(inspectBtn).toBeVisible()
  await page.evaluate(() => {
    window.__financeMockFault = 500
  })
  await inspectBtn.click()
  await expect(
    page.getByText(/Máy chủ tài chính đang gặp sự cố tạm thời/),
  ).toBeVisible()
  await expect(page.locator('#recon-refund-amount')).toHaveCount(0)
  await page.evaluate(() => {
    window.__financeMockFault = undefined
  })
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.locator('#recon-refund-amount')).toBeVisible()
  await expect(page.getByText('Số tiền đủ điều kiện hoàn:')).toBeVisible()
  await expect(page.locator('#recon-refund-amount')).toHaveValue('100000')

  // Simulate 409 stale eligibility (one-shot fault on POST; GET reload succeeds):
  // does NOT auto-reduce amount, reloads eligibility & requires explicit reconfirmation
  await page.locator('#recon-refund-amount').fill('40000')
  await page.evaluate(() => {
    window.__financeMockFaultOnce = 'REFUND_AMOUNT_EXCEEDED'
  })
  await page.getByRole('button', { name: 'Tạo yêu cầu hoàn tiền' }).click()
  await expect(page.locator('#recon-refund-amount')).toHaveValue('40000')
  await expect(
    page.getByText(/Số tiền đủ điều kiện hoàn trên máy chủ đã cập nhật thành/),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Tạo yêu cầu hoàn tiền' }),
  ).toBeDisabled()
  await page
    .getByRole('checkbox', {
      name: /Tôi đã kiểm tra lại số tiền đủ điều kiện hoàn mới/,
    })
    .check()
  // Submit after explicit reconfirmation -> creates REQUESTED refund (never "Đã hoàn tiền")
  await page.getByRole('button', { name: 'Tạo yêu cầu hoàn tiền' }).click()
  await expect(
    page.getByText(/Đã tạo yêu cầu hoàn tiền #\d+/).first(),
  ).toBeVisible()
  await expect(page.locator('#recon-refund-amount')).toHaveValue('60000')
  await page.getByRole('button', { name: 'Đóng', exact: true }).click()

  // Ambiguous receipt #307 (UNKNOWN_ORDER): reason is NOT auto-assigned; submit disabled until ADMIN chooses
  await page
    .getByRole('button', { name: 'Kiểm tra & Hoàn tiền biên nhận' })
    .nth(2)
    .click()
  await expect(page.locator('#recon-refund-reason')).toHaveValue('')
  await expect(
    page.getByRole('button', { name: 'Tạo yêu cầu hoàn tiền' }),
  ).toBeDisabled()
  await page.getByRole('button', { name: 'Đóng', exact: true }).click()

  // ADMIN Financial Report Tab on /reports (distinguishes period flows vs asOf balances & handles negative netCashFlowVnd)
  await navigate(page, '/reports')
  await page.getByRole('tab', { name: 'Báo cáo tài chính' }).click()
  await expect(
    page.getByRole('heading', { name: /Dòng tiền & Doanh thu trong kỳ/ }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: /Số dư hiện tại \(tính đến/ }),
  ).toBeVisible()
  await expect(page.getByText('Ròng: -50.000 ₫')).toBeVisible()

  // ==================== FE-FIN22: Responsive 320px & Dark Mode ====================
  await page.setViewportSize({ width: 320, height: 700 })
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  const reportOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(reportOverflow).toBeLessThanOrEqual(2)
  await navigate(page, '/bills/402')
  await page.getByText('BILL000402').first().waitFor({ state: 'visible' })
  const billOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(billOverflow).toBeLessThanOrEqual(2)

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.evaluate(() => document.documentElement.classList.remove('dark'))

  // No sensitive financial data persisted in localStorage/sessionStorage
  const storageKeys = await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
  }))
  expect(storageKeys.session).toEqual([])
  expect(storageKeys.local.every((k) => k === 'clinic-theme')).toBe(true)

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('MOCK ONLY — S4-07-B Durable Price Confirmation (409 CHECKOUT_PRICE_CHANGED, Decline, Reconfirm, Deposit 0->Positive, Timeout Same requestKey) (FINAL-FE01–FINAL-FE06)', async ({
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
  await establishMockSession(page, 'PATIENT', '50')
  await expect(page).toHaveURL(/\/booking$/)

  // 1) Select GENERAL_CHECKUP (300.000 / 50.000) -> reach Step 4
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

  // Simulate timeout / unknown outcome FIRST -> verify explicit retry preserves SAME requestKey
  await page.evaluate(() => {
    window.__checkoutMockObservedKeys = []
    window.__checkoutMockFault = 'NETWORK_TIMEOUT'
  })
  await page
    .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
    .click()
  await expect(page.getByRole('alert')).toContainText(
    'Không rõ kết quả từ máy chủ',
  )
  await expect(page).toHaveURL(/\/booking$/)

  // Now clear timeout fault, mutate authoritative catalog price & deposit mid-flight -> 409 CHECKOUT_PRICE_CHANGED
  await page.evaluate(() => {
    window.__checkoutMockFault = 0
    window.__serviceCatalogMockOverrides = {
      '1': { priceVnd: '360000', depositVnd: '80000' },
    }
  })
  await page
    .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
    .click()

  // Same requestKey was sent on timeout retry before price change!
  const keysBeforeReconfirm = await page.evaluate(
    () => window.__checkoutMockObservedKeys ?? [],
  )
  expect(keysBeforeReconfirm.length).toBe(2)
  expect(keysBeforeReconfirm[0]).toBe(keysBeforeReconfirm[1])

  // Must remain on /booking (no booking created, no QR), show old vs new diff, and require explicit reconfirmation
  await expect(page).toHaveURL(/\/booking$/)
  const pricePanel = page.getByTestId('checkout-price-changed-panel')
  await expect(pricePanel).toBeVisible()
  await expect(pricePanel).toContainText('300.000 ₫')
  await expect(pricePanel).toContainText('360.000 ₫')
  await expect(pricePanel).toContainText('50.000 ₫')
  await expect(pricePanel).toContainText('80.000 ₫')
  await expect(
    pricePanel.getByRole('button', {
      name: 'Xác nhận giá mới & tiếp tục đặt lịch',
    }),
  ).toBeDisabled()

  // User declines -> returns to Step 1 without creating any booking
  await pricePanel
    .getByRole('button', { name: 'Hủy & chọn dịch vụ khác' })
    .click()
  await expect(page).toHaveURL(/\/booking$/)
  await expect(page.locator('#checkout-service-search')).toBeVisible()

  // 2) Test 0 -> positive deposit transition (PEDIATRIC_VISIT starts 250.000 / 0 -> changes to 250.000 / 60.000)
  await page.evaluate(() => {
    window.__serviceCatalogMockOverrides = {}
    window.__checkoutMockObservedKeys = []
  })
  await page
    .getByRole('listitem')
    .filter({ has: page.getByText('PEDIATRIC_VISIT', { exact: true }) })
    .getByRole('button', { name: 'Chọn dịch vụ này' })
    .click()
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

  // Admin raises deposit from 0 -> 60.000 before user submits
  await page.evaluate(() => {
    window.__serviceCatalogMockOverrides = {
      '3': { priceVnd: '250000', depositVnd: '60000' },
    }
  })
  await page.getByRole('button', { name: 'Xác nhận đặt lịch khám' }).click()

  const zeroToPosPanel = page.getByTestId('checkout-price-changed-panel')
  await expect(zeroToPosPanel).toBeVisible()
  await expect(zeroToPosPanel).toContainText('60.000 ₫')
  await expect(zeroToPosPanel).toContainText('Chờ thanh toán')

  // Explicitly reconfirm -> sends NEW requestKey with updated quote -> creates AWAITING_PAYMENT checkout with QR
  await zeroToPosPanel.locator('#checkout-price-reconfirm').check()
  await zeroToPosPanel
    .getByRole('button', { name: 'Xác nhận giá mới & tiếp tục đặt lịch' })
    .click()

  await expect(page).toHaveURL(/\/booking\/checkout\/\d+$/)
  await expect(
    page.getByRole('heading', { name: 'Đang giữ chỗ — Thanh toán đặt cọc' }),
  ).toBeVisible()
  await expect(page.getByText('60.000 ₫').first()).toBeVisible()

  const keysAfterReconfirm = await page.evaluate(
    () => window.__checkoutMockObservedKeys ?? [],
  )
  expect(keysAfterReconfirm.length).toBe(2)
  expect(keysAfterReconfirm[1]).not.toBe(keysAfterReconfirm[0])

  // Clean up mock overrides
  await page.evaluate(() => {
    delete window.__serviceCatalogMockOverrides
    delete window.__checkoutMockObservedKeys
    window.__checkoutMockFault = 0
  })

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})
