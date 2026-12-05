import { describe, expect, it, vi } from 'vitest'
import { loadScheduleDoctors } from '../src/schedule/doctors'
import type { AuthUser } from '../src/auth/types'
import type { DirectoryGateway, Doctor } from '../src/directory/model'

const user: AuthUser = {
  id: '700',
  role: 'DOCTOR',
  fullName: 'Synthetic',
  email: 'schedule@example.invalid',
}
const doctor: Doctor = {
  id: '91',
  userId: '700',
  doctorCode: 'QA91',
  fullName: 'Synthetic',
  specialtyId: '8',
  specialtyName: 'Synthetic',
  biography: '',
  active: true,
}
function gateway(items: Doctor[], pages = 1) {
  return {
    listDoctors: vi.fn(async (query) => ({
      items: query.page === 0 ? items : [{ ...doctor, id: '92' }],
      page: query.page,
      pageSize: 100,
      total: pages === 1 ? items.length : 101,
      totalPages: pages,
    })),
  } as unknown as DirectoryGateway
}
describe('Real doctor directory for schedules', () => {
  it('resolves the linked doctor ID rather than assuming userId equals doctorId', async () => {
    expect(
      (
        await loadScheduleDoctors(
          gateway([doctor]),
          user,
          new AbortController().signal,
        )
      )[0]?.id,
    ).toBe('91')
  })
  it.each(
    [[], [{ ...doctor, userId: '701' }], [doctor, { ...doctor, id: '92' }]].map(
      (items) => ({ items }),
    ),
  )(
    'fails closed for missing, foreign or ambiguous doctor profile',
    async ({ items }) => {
      await expect(
        loadScheduleDoctors(gateway(items), user, new AbortController().signal),
      ).rejects.toMatchObject({ code: 'DOCTOR_PROFILE_REQUIRED' })
    },
  )
  it.each(['ADMIN', 'RECEPTIONIST'] as const)(
    'loads every page for %s without requiring hidden userId',
    async (role) => {
      const api = gateway([{ ...doctor, userId: undefined }], 2)
      const result = await loadScheduleDoctors(
        api,
        { ...user, role },
        new AbortController().signal,
      )
      expect(result.map((item) => item.id)).toEqual(['91', '92'])
      expect(api.listDoctors).toHaveBeenCalledTimes(2)
    },
  )
  it('does not call the API after cancellation and does not fall back after an API error', async () => {
    const controller = new AbortController()
    controller.abort()
    const api = gateway([doctor])
    await expect(
      loadScheduleDoctors(api, user, controller.signal),
    ).rejects.toThrow()
    expect(api.listDoctors).not.toHaveBeenCalled()
    vi.mocked(api.listDoctors).mockRejectedValueOnce(
      new Error('Synthetic API failure'),
    )
    await expect(
      loadScheduleDoctors(api, user, new AbortController().signal),
    ).rejects.toThrow('Synthetic API failure')
  })
})
