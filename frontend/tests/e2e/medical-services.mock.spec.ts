import { expect, test, type Page } from '@playwright/test'

async function establishMockSession(
  page: Page,
  role: 'ADMIN' | 'RECEPTIONIST' | 'DOCTOR' | 'PATIENT',
) {
  await page.evaluate(async (nextRole) => {
    // @ts-expect-error Vite serves DEV-only module directly.
    const store = await import('/src/auth/session-store.ts')
    store.establishSession(store.beginAuthentication(), crypto.randomUUID(), {
      id:
        nextRole === 'ADMIN'
          ? '1001'
          : nextRole === 'RECEPTIONIST'
            ? '1002'
            : '1003',
      fullName: `Synthetic ${nextRole}`,
      email: `${nextRole.toLowerCase()}@example.invalid`,
      role: nextRole,
    })
  }, role)
}

async function navigate(page: Page, path: string) {
  await page.evaluate((target) => {
    history.pushState(null, '', target)
    dispatchEvent(new PopStateEvent('popstate'))
  }, path)
}

test('MOCK ONLY — FR-16 Medical Services UI, RBAC, Validation, Version Conflict, Specialty Warning & Responsive (FE-MS01–FE-MS16)', async ({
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

  await page.goto('/login')
  await page
    .getByRole('heading', { name: 'Chào mừng trở lại', level: 1 })
    .waitFor()

  // FE-MS03: DOCTOR & PATIENT blocked from /services
  await establishMockSession(page, 'DOCTOR')
  await expect(page).toHaveURL(/\/dashboard$/)
  await navigate(page, '/services')
  await expect(page).toHaveURL(/\/forbidden$/)

  await establishMockSession(page, 'PATIENT')
  await navigate(page, '/booking')
  await expect(page).toHaveURL(/\/booking$/)
  await page.getByRole('heading', { level: 1 }).waitFor()
  await navigate(page, '/services')
  await expect(page).toHaveURL(/\/forbidden$/)

  // FE-MS02: RECEPTIONIST read-only on /services
  await establishMockSession(page, 'RECEPTIONIST')
  await navigate(page, '/services')
  await expect(
    page.getByRole('heading', { name: 'Danh mục dịch vụ khám', level: 1 }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Thêm dịch vụ' })).toHaveCount(
    0,
  )
  await expect(page.getByRole('button', { name: 'Chỉnh sửa' })).toHaveCount(0)

  // FE-MS01: ADMIN full access
  await establishMockSession(page, 'ADMIN')
  await navigate(page, '/services')
  await expect(page.getByRole('button', { name: 'Thêm dịch vụ' })).toBeVisible()
  await expect(page.getByText('GENERAL_CHECKUP', { exact: true })).toBeVisible()

  // FE-MS04: Error state & retry
  await page.evaluate(() => {
    window.__serviceCatalogMockFault = 500
  })
  await page.getByLabel('Trạng thái').selectOption('active')
  await expect(page.getByRole('alert')).toBeVisible()
  await page.evaluate(() => {
    window.__serviceCatalogMockFault = 0
  })
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.getByText('GENERAL_CHECKUP', { exact: true })).toBeVisible()

  // FE-MS05: Search, filter, empty state & reset
  await page.getByLabel('Tìm theo mã hoặc tên dịch vụ').fill('NO_SUCH_SERVICE')
  await page.getByRole('button', { name: 'Tìm', exact: true }).click()
  await expect(page.getByText('Không tìm thấy dịch vụ phù hợp')).toBeVisible()
  await page.getByRole('button', { name: 'Đặt lại bộ lọc' }).first().click()
  await expect(page.getByText('GENERAL_CHECKUP', { exact: true })).toBeVisible()

  // FE-MS08 / FE-MS09 / FE-MS10 / FE-MS13: Validation & duplicate code
  await page.getByRole('button', { name: 'Thêm dịch vụ' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('#service-field-code').fill('general_checkup')
  await expect(dialog.locator('#service-field-code')).toHaveValue(
    'GENERAL_CHECKUP',
  )
  await dialog.locator('#service-field-name').fill('Khám kiểm thử')
  await dialog.locator('#service-field-priceVnd').fill('100.000')
  await dialog.locator('#service-field-depositVnd').fill('200.000')
  await dialog.getByRole('button', { name: 'Tạo dịch vụ' }).click()
  await expect(
    dialog.getByText('Tiền đặt cọc không được vượt quá giá dịch vụ.'),
  ).toBeVisible()

  // Fix deposit <= price, trigger duplicate code (SERVICE_CODE_EXISTS)
  await dialog.locator('#service-field-depositVnd').fill('50.000')
  await dialog.getByRole('button', { name: 'Tạo dịch vụ' }).click()
  await expect(
    dialog.getByText('Mã dịch vụ đã được sử dụng.').first(),
  ).toBeVisible()

  // FE-MS06 & FE-MS15: Create valid service + double-submit protection
  await dialog.locator('#service-field-code').fill('ultra_sound_01')
  await dialog.locator('#service-field-name').fill('Siêu âm tổng quát')
  await dialog.locator('#service-field-priceVnd').fill('500.000')
  await dialog.locator('#service-field-depositVnd').fill('100.000')
  await dialog.locator('#service-field-slotMinutes').selectOption('30')
  await expect(dialog.getByText('400.000 ₫')).toBeVisible()

  await page.evaluate(() => {
    let release!: () => void
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    window.__serviceCatalogMockGate = { wait, calls: 0 }
    ;(window as unknown as { __releaseGate: () => void }).__releaseGate =
      release
  })
  const createBtn = dialog.getByRole('button', { name: 'Tạo dịch vụ' })
  await createBtn.click()
  await expect(
    dialog.getByRole('button', { name: 'Đang lưu...' }),
  ).toBeDisabled()
  await expect
    .poll(() =>
      page.evaluate(() => window.__serviceCatalogMockGate?.calls ?? 0),
    )
    .toBe(1)
  await page.evaluate(() => {
    ;(window as unknown as { __releaseGate: () => void }).__releaseGate()
    delete window.__serviceCatalogMockGate
  })
  await expect(dialog).toBeHidden()
  await expect(page.getByText('ULTRA_SOUND_01', { exact: true })).toBeVisible()

  // FE-MS07 & FE-MS12: Edit + Version Conflict -> reload latest preserving draft -> retry
  const targetCard = page.getByRole('listitem').filter({
    has: page.getByText('GENERAL_CHECKUP', { exact: true }),
  })
  await targetCard.getByRole('button', { name: 'Chỉnh sửa' }).click()
  const editDialog = page.getByRole('dialog')
  await editDialog.locator('#service-field-priceVnd').fill('350.000')
  await editDialog.locator('#service-field-depositVnd').fill('70.000')

  await page.evaluate(() => {
    window.__serviceCatalogForceConflictId = '1'
  })
  await editDialog.getByRole('button', { name: 'Lưu thay đổi' }).click()
  await expect(editDialog.getByRole('alert')).toContainText(
    'Dữ liệu dịch vụ vừa được người khác cập nhật',
  )
  // Draft must NOT be silently overwritten
  await expect(editDialog.locator('#service-field-priceVnd')).toHaveValue(
    '350.000',
  )
  await editDialog.getByRole('button', { name: 'Tải lại bản mới nhất' }).click()
  await expect(
    editDialog.getByText(/Đã tải bản mới nhất từ máy chủ/),
  ).toBeVisible()
  await expect(editDialog.locator('#service-field-priceVnd')).toHaveValue(
    '350.000',
  )
  await editDialog.getByRole('button', { name: 'Lưu thay đổi' }).click()
  await expect(editDialog).toBeHidden()
  await expect(targetCard.getByText('350.000 ₫')).toBeVisible()
  await expect(targetCard.getByText('70.000 ₫')).toBeVisible()
  await expect(targetCard.getByText('280.000 ₫')).toBeVisible()

  // FE-MS11: Toggle active/inactive
  await targetCard.getByRole('button', { name: 'Tắt hoạt động' }).click()
  const confirmDialog = page.getByRole('alertdialog')
  await confirmDialog.getByRole('button', { name: 'Xác nhận' }).click()
  await expect(confirmDialog).toBeHidden()
  await expect(
    targetCard.getByText('Ngừng hoạt động', { exact: true }),
  ).toBeVisible()

  // FE-MS16: Mobile 320px responsive & dark mode check (no horizontal overflow)
  await page.setViewportSize({ width: 320, height: 700 })
  await page.evaluate(() => {
    document.documentElement.classList.add('dark')
  })
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(overflow).toBeLessThanOrEqual(2)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark')
  })

  // FE-MS14: Specialty deactivation blocked by active medical services on /specialties
  await navigate(page, '/specialties')
  await page.evaluate(() => {
    window.__directoryMockBlockedSpecialtyServices = '1'
  })
  const specCard = page.getByRole('listitem', { includeHidden: true }).filter({
    has: page.getByRole('heading', {
      name: 'DEMO · Nội tổng quát 1',
      exact: true,
      includeHidden: true,
    }),
  })
  await specCard.getByRole('button', { name: /Tắt hoạt động/ }).click()
  const specDialog = page.getByRole('alertdialog')
  await specDialog
    .getByRole('button', { name: 'Xác nhận', exact: true })
    .click()
  await expect(specDialog.getByRole('alert')).toContainText(
    'Chuyên khoa còn dịch vụ khám đang hoạt động',
  )
  await expect(
    specCard.getByText('Đang hoạt động', { exact: true }),
  ).toBeVisible()

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})
