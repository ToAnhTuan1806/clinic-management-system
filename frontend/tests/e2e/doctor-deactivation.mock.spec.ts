import { test, expect } from '@playwright/test'

test('DC16 doctor deactivation conflict preserves active UI and permits retry without false success', async ({
  page,
}) => {
  await page.goto('/login')
  await page
    .getByRole('heading', { name: 'Chào mừng trở lại', level: 1 })
    .waitFor()
  await page.evaluate(async () => {
    // @ts-expect-error Vite serves this DEV-only module directly.
    const store = await import('/src/auth/session-store.ts')
    store.establishSession(store.beginAuthentication(), crypto.randomUUID(), {
      id: '1001',
      fullName: 'Synthetic admin',
      email: 'admin@example.invalid',
      role: 'ADMIN',
    })
  })
  await expect(page).not.toHaveURL(/\/login$/)
  await page.evaluate(() => {
    window.__directoryMockBlockedDoctor = '1'
    history.pushState(null, '', '/doctors')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  const doctor = page.getByRole('listitem', { includeHidden: true }).filter({
    has: page.getByRole('heading', {
      name: 'DEMO · Bác sĩ 01',
      exact: true,
      includeHidden: true,
    }),
  })
  await expect(
    doctor.getByText('Đang hoạt động', { exact: true }),
  ).toBeVisible()
  await doctor.getByRole('button', { name: /Tắt hoạt động/ }).click()
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button', { name: 'Xác nhận', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText(
    'Bác sĩ còn lịch khám cần xử lý',
  )
  await expect(
    doctor.getByText('Đang hoạt động', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('DEMO · Đã lưu thay đổi.', { exact: true }),
  ).toHaveCount(0)
  await page.evaluate(() => {
    delete window.__directoryMockBlockedDoctor
  })
  await dialog.getByRole('button', { name: 'Xác nhận', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(
    doctor.getByText('Ngừng hoạt động', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('DEMO · Đã lưu thay đổi.', { exact: true }),
  ).toBeVisible()
})
