import { expect, test, type Page } from '@playwright/test'

// HTTP MOCK ONLY: verifies FR-05 advisory duplicate patient warning dialog,
// payload confirmation replay, double-submit protection, draft/session invalidation,
// privacy (no PII leak), and patient CRUD regression.

interface MockPatient {
  id: string
  patientCode: string
  fullName: string
  dateOfBirth: string | null
  sex: 'FEMALE' | 'MALE' | 'OTHER' | 'UNKNOWN'
  phone: string | null
  address: string | null
  isActive: boolean
  userId: string | null
}

const normalizeName = (value: string) =>
  value.trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase()
const normalizePhone = (value: string) =>
  value.trim().replace(/[\s\-./()–—]+/g, '')

async function loginAs(page: Page, role: 'ADMIN' | 'RECEPTIONIST') {
  await page.goto('/login')
  await page.getByLabel('Email').fill(`${role.toLowerCase()}@clinic.local`)
  await page.getByLabel('Mật khẩu', { exact: true }).fill('LocalPass12345!')
  await page.getByRole('button', { name: 'Đăng nhập' }).click()
  await page.waitForURL('**/dashboard')
}

test('MOCK ONLY — FR-05 duplicate patient warning dialog, confirmation replay, double-submit, invalidation & regression', async ({
  page,
}) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))

  let currentRole: 'ADMIN' | 'RECEPTIONIST' = 'RECEPTIONIST'
  let delayNextConfirmedPost = false
  const postPayloads: Record<string, unknown>[] = []
  const patchPayloads: Record<string, unknown>[] = []

  const store: MockPatient[] = [
    {
      id: '1',
      patientCode: 'BN000001',
      fullName: 'Nguyễn Văn An',
      dateOfBirth: '1985-04-12',
      sex: 'MALE',
      phone: '0912345678',
      address: '123 Phố Huế, Hà Nội',
      isActive: true,
      userId: '10',
    },
    {
      id: '2',
      patientCode: 'BN000002',
      fullName: 'Trần Thị Bình',
      dateOfBirth: '1992-09-25',
      sex: 'FEMALE',
      phone: '0987654321',
      address: '45 Đường Láng, Hà Nội',
      isActive: true,
      userId: null,
    },
  ]
  let nextId = 50

  await page.route('**/api/v1/auth/login', async (route) => {
    await route.fulfill({
      json: {
        data: { accessToken: `mock-${currentRole.toLowerCase()}-token` },
      },
    })
  })

  await page.route('**/api/v1/auth/me', async (route) => {
    await route.fulfill({
      json: {
        data: {
          id: currentRole === 'ADMIN' ? '1' : '2',
          fullName:
            currentRole === 'ADMIN' ? 'Quản trị viên' : 'Lễ tân Nguyễn Lan',
          email: `${currentRole.toLowerCase()}@clinic.local`,
          role: currentRole,
          status: 'ACTIVE',
        },
      },
    })
  })

  await page.route('**/api/v1/dashboard/summary*', async (route) => {
    const url = new URL(route.request().url())
    await route.fulfill({
      json: {
        data: {
          from: url.searchParams.get('from') ?? '2026-11-01',
          to: url.searchParams.get('to') ?? '2026-11-30',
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
        },
      },
    })
  })

  await page.route('**/api/v1/notifications*', async (route) => {
    await route.fulfill({
      json: {
        data: {
          items: [],
          page: 0,
          size: 20,
          totalElements: 0,
          totalPages: 0,
          unreadCount: 0,
        },
      },
    })
  })

  await page.route(
    (url) => url.pathname === '/api/v1/patients',
    async (route) => {
      const req = route.request()
      if (req.method() === 'GET') {
        await route.fulfill({
          status: 200,
          json: {
            data: {
              items: store,
              page: 0,
              size: 10,
              totalElements: store.length,
              totalPages: Math.ceil(store.length / 10),
            },
          },
        })
        return
      }
      if (req.method() === 'POST') {
        const payload = req.postDataJSON() as Record<string, unknown>
        postPayloads.push(payload)

        if (payload.acknowledgeDuplicate === true && delayNextConfirmedPost) {
          delayNextConfirmedPost = false
          await new Promise((resolve) => setTimeout(resolve, 350))
        }

        const fullName = String(payload.fullName ?? '')
        const dob = payload.dateOfBirth ? String(payload.dateOfBirth) : null
        const phone = payload.phone ? String(payload.phone) : null
        const isDuplicate =
          dob !== null &&
          phone !== null &&
          store.some(
            (p) =>
              p.dateOfBirth === dob &&
              p.phone !== null &&
              normalizeName(p.fullName) === normalizeName(fullName) &&
              normalizePhone(p.phone) === normalizePhone(phone),
          )

        if (isDuplicate && payload.acknowledgeDuplicate !== true) {
          await route.fulfill({
            status: 409,
            contentType: 'application/problem+json',
            json: {
              type: 'about:blank',
              title: 'Conflict',
              status: 409,
              detail:
                'A patient record with matching identifying details already exists. Review the details or confirm to continue.',
              instance: '/api/v1/patients',
              code: 'POSSIBLE_DUPLICATE_PATIENT',
            },
          })
          return
        }

        const created: MockPatient = {
          id: String(++nextId),
          patientCode: String(payload.patientCode),
          fullName,
          dateOfBirth: dob,
          sex: (payload.sex as MockPatient['sex']) ?? 'FEMALE',
          phone,
          address: payload.address ? String(payload.address) : null,
          isActive: true,
          userId: payload.userId ? String(payload.userId) : null,
        }
        store.push(created)
        await route.fulfill({ status: 201, json: { data: created } })
        return
      }
      await route.fallback()
    },
  )

  await page.route(
    (url) => /^\/api\/v1\/patients\/\d+$/.test(url.pathname),
    async (route) => {
      const req = route.request()
      const id = new URL(req.url()).pathname.split('/').pop()!
      const existing = store.find((p) => p.id === id)
      if (!existing) {
        await route.fulfill({
          status: 404,
          contentType: 'application/problem+json',
          json: {
            status: 404,
            code: 'RESOURCE_NOT_FOUND',
            detail: 'Resource was not found.',
          },
        })
        return
      }
      if (req.method() === 'GET') {
        await route.fulfill({ status: 200, json: { data: existing } })
        return
      }
      if (req.method() === 'PATCH') {
        const payload = req.postDataJSON() as Record<string, unknown>
        patchPayloads.push(payload)

        if (typeof payload.isActive === 'boolean' && !('fullName' in payload)) {
          existing.isActive = payload.isActive
          await route.fulfill({ status: 200, json: { data: existing } })
          return
        }

        const effectiveName = String(payload.fullName ?? existing.fullName)
        const effectiveDob =
          payload.dateOfBirth !== undefined && payload.dateOfBirth !== null
            ? String(payload.dateOfBirth)
            : existing.dateOfBirth
        const effectivePhone =
          payload.phone !== undefined && payload.phone !== null
            ? String(payload.phone)
            : existing.phone

        const identifyingChanged =
          normalizeName(existing.fullName) !== normalizeName(effectiveName) ||
          existing.dateOfBirth !== effectiveDob ||
          normalizePhone(existing.phone ?? '') !==
            normalizePhone(effectivePhone ?? '')

        const isDuplicate =
          identifyingChanged &&
          effectiveDob !== null &&
          effectivePhone !== null &&
          store.some(
            (p) =>
              p.id !== id &&
              p.dateOfBirth === effectiveDob &&
              p.phone !== null &&
              normalizeName(p.fullName) === normalizeName(effectiveName) &&
              normalizePhone(p.phone) === normalizePhone(effectivePhone),
          )

        if (isDuplicate && payload.acknowledgeDuplicate !== true) {
          await route.fulfill({
            status: 409,
            contentType: 'application/problem+json',
            json: {
              type: 'about:blank',
              title: 'Conflict',
              status: 409,
              detail:
                'A patient record with matching identifying details already exists. Review the details or confirm to continue.',
              instance: `/api/v1/patients/${id}`,
              code: 'POSSIBLE_DUPLICATE_PATIENT',
            },
          })
          return
        }

        existing.patientCode = String(
          payload.patientCode ?? existing.patientCode,
        )
        existing.fullName = effectiveName
        existing.dateOfBirth = effectiveDob
        existing.phone = effectivePhone
        existing.address =
          payload.address !== undefined
            ? (payload.address as string | null)
            : existing.address
        if (payload.sex) existing.sex = payload.sex as MockPatient['sex']
        if (payload.userId !== undefined)
          existing.userId = payload.userId as string | null
        await route.fulfill({ status: 200, json: { data: existing } })
        return
      }
      await route.fallback()
    },
  )

  await loginAs(page, 'RECEPTIONIST')
  await page.getByRole('link', { name: 'Bệnh nhân' }).click()
  await page.getByRole('heading', { name: 'Quản lý bệnh nhân' }).waitFor()

  // PD17 & PD18: Duplicate warning dialog opens, shows Vietnamese copy with zero other-patient PII,
  // does not auto-resend, and cancelling sends no save request.
  await page.getByRole('button', { name: 'Thêm bệnh nhân' }).click()
  await page.locator('#patient-field-patientCode').fill('BN900001')
  await page.locator('#patient-field-fullName').fill('  nguyễn   Văn  An  ')
  await page.locator('#patient-field-dateOfBirth').fill('1985-04-12')
  await page.locator('#patient-field-phone').fill('0912-345-678')
  await page.locator('#patient-field-address').fill('Địa chỉ mới 1')
  await page.getByRole('button', { name: 'Tạo hồ sơ' }).click()

  const confirmDialog = page.getByRole('alertdialog')
  await expect(confirmDialog).toBeVisible()
  await expect(
    confirmDialog.getByText('Có thể trùng hồ sơ bệnh nhân'),
  ).toBeVisible()
  // Privacy (PD16/PD17): must not leak existing patient code or address
  const dialogText = await confirmDialog.innerText()
  expect(dialogText).not.toContain('BN000001')
  expect(dialogText).not.toContain('123 Phố Huế')
  expect(dialogText).not.toContain('0912345678')
  expect(postPayloads).toHaveLength(1)
  expect(postPayloads[0]).not.toHaveProperty('acknowledgeDuplicate')

  // PD18: Cancel keeps form intact and sends no second POST
  await confirmDialog.getByRole('button', { name: 'Kiểm tra lại' }).click()
  await expect(confirmDialog).toBeHidden()
  expect(postPayloads).toHaveLength(1)
  await expect(page.locator('#patient-field-patientCode')).toHaveValue(
    'BN900001',
  )

  // PD19 & PD20: Re-submit -> dialog opens -> confirm sends exact payload with acknowledgeDuplicate=true
  // while disabling buttons during in-flight request (double-submit protection).
  delayNextConfirmedPost = true
  await page.getByRole('button', { name: 'Tạo hồ sơ' }).click()
  await expect(confirmDialog).toBeVisible()
  expect(postPayloads).toHaveLength(2)

  const confirmBtn = confirmDialog.getByRole('button', {
    name: 'Vẫn tiếp tục lưu',
  })
  const cancelBtn = confirmDialog.getByRole('button', { name: 'Kiểm tra lại' })
  await confirmBtn.click()
  await expect(cancelBtn).toBeDisabled()
  await expect(
    confirmDialog.getByRole('button', { name: 'Đang lưu…' }),
  ).toBeDisabled()

  await expect(confirmDialog).toBeHidden()
  await expect(
    page.getByText('Hồ sơ bệnh nhân đã được lưu thành công.'),
  ).toBeVisible()
  expect(postPayloads).toHaveLength(3)
  expect(postPayloads[2]).toEqual({
    ...postPayloads[1],
    acknowledgeDuplicate: true,
  })
  await expect(page.getByRole('cell', { name: 'BN900001' })).toBeVisible()

  // PD21: Edit patient #2 to trigger duplicate, cancel, modify draft -> old confirmation invalidated
  await page
    .getByRole('button', { name: 'Chỉnh sửa Trần Thị Bình' })
    .first()
    .click()
  await page.locator('#patient-field-fullName').fill('Nguyễn Văn An')
  await page.locator('#patient-field-dateOfBirth').fill('1985-04-12')
  await page.locator('#patient-field-phone').fill('0912.345.678')
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click()
  await expect(confirmDialog).toBeVisible()
  expect(patchPayloads).toHaveLength(1)
  expect(patchPayloads[0]).not.toHaveProperty('acknowledgeDuplicate')

  await confirmDialog.getByRole('button', { name: 'Kiểm tra lại' }).click()
  await expect(confirmDialog).toBeHidden()
  // Modify draft phone so it no longer collides -> sends normal PATCH without acknowledgeDuplicate
  await page.locator('#patient-field-phone').fill('0988111222')
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(confirmDialog).toBeHidden()
  expect(patchPayloads).toHaveLength(2)
  expect(patchPayloads[1]).not.toHaveProperty('acknowledgeDuplicate')

  // PD23: Regression — toggle active status works without duplicate warning
  await page
    .getByRole('button', {
      name: /Ngừng hoạt động.*BN000001|Ngừng hoạt động Nguyễn Văn An/,
    })
    .first()
    .click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: /Ngừng hoạt động|Xác nhận/ })
    .click()
  await expect(page.getByRole('alertdialog')).toBeHidden()

  // PD21 / Privacy: No PII or duplicate confirmation state in localStorage / sessionStorage
  const storedValues = await page.evaluate(() => [
    ...Object.entries(localStorage),
    ...Object.entries(sessionStorage),
  ])
  for (const [key, value] of storedValues) {
    expect(key).not.toMatch(/duplicate|patient/i)
    expect(value).not.toContain('Nguyễn Văn An')
    expect(value).not.toContain('0912345678')
    expect(value).not.toContain('BN900001')
  }

  // PD21: Trigger dialog then switch session (logout) -> dialog & modal close cleanly
  await page.getByRole('button', { name: 'Thêm bệnh nhân' }).click()
  await page.locator('#patient-field-patientCode').fill('BN900002')
  await page.locator('#patient-field-fullName').fill('Nguyễn Văn An')
  await page.locator('#patient-field-dateOfBirth').fill('1985-04-12')
  await page.locator('#patient-field-phone').fill('0912345678')
  await page.getByRole('button', { name: 'Tạo hồ sơ' }).click()
  await expect(confirmDialog).toBeVisible()
  // Simulate 401 session expiry on confirm -> clears session & redirects to login
  currentRole = 'ADMIN'
  await page.route(
    (url) => url.pathname === '/api/v1/patients',
    async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 401,
          contentType: 'application/problem+json',
          json: {
            status: 401,
            code: 'INVALID_ACCESS_TOKEN',
            detail: 'Invalid access token.',
          },
        })
        return
      }
      await route.fallback()
    },
  )
  await confirmDialog.getByRole('button', { name: 'Vẫn tiếp tục lưu' }).click()
  await page.waitForURL('**/login')
  await expect(page.getByRole('alertdialog')).toBeHidden()

  expect(pageErrors).toEqual([])
})
