import { afterEach, expect, it, vi } from 'vitest'
import axios, { AxiosError } from 'axios'
import {
  beginAuthentication,
  clearSession,
  establishSession,
} from '../src/auth/session-store'
import { createDirectoryApi } from '../src/directory/api'
import { DirectoryError, directoryMessage } from '../src/directory/model'
import { createDirectoryMock } from '../src/testing/directory-mock'

const signal = () => new AbortController().signal
function login() {
  establishSession(beginAuthentication(), crypto.randomUUID(), {
    id: '1001',
    role: 'ADMIN',
    fullName: 'Synthetic admin',
    email: 'admin@example.invalid',
  })
}
afterEach(() => {
  clearSession()
  vi.unstubAllGlobals()
})

it('DC16 maps the real HTTP 409 without hiding it or inventing a successful update', async () => {
  login()
  const client = axios.create({
    adapter: async (config) => {
      expect(config.method).toBe('patch')
      expect(config.url).toBe('/api/v1/doctors/1')
      expect(JSON.parse(config.data)).toEqual({ isActive: false })
      throw new AxiosError('Conflict', 'ERR_BAD_REQUEST', config, undefined, {
        status: 409,
        statusText: 'Conflict',
        headers: {},
        config,
        data: {
          type: 'about:blank',
          title: 'Conflict',
          status: 409,
          code: 'DOCTOR_HAS_ACTIVE_APPOINTMENTS',
          detail: 'Doctor has appointments requiring attention.',
        },
      })
    },
  })
  await expect(
    createDirectoryApi(client).setActive('doctors', '1', false, signal()),
  ).rejects.toMatchObject({
    code: 'DOCTOR_HAS_ACTIVE_APPOINTMENTS',
    status: 409,
  })
  expect(
    directoryMessage(new DirectoryError('DOCTOR_HAS_ACTIVE_APPOINTMENTS', 409)),
  ).toContain('Bác sĩ còn lịch khám cần xử lý')
})

it('DC16 mock keeps the doctor active on conflict and allows retry after appointments are handled', async () => {
  login()
  const state = { __directoryMockBlockedDoctor: '1' }
  vi.stubGlobal('window', state)
  const gateway = createDirectoryMock({ latency: 0 })
  await expect(
    gateway.setActive('doctors', '1', false, signal()),
  ).rejects.toMatchObject({
    code: 'DOCTOR_HAS_ACTIVE_APPOINTMENTS',
    status: 409,
  })
  expect((await gateway.getDoctor('1', signal())).active).toBe(true)
  state.__directoryMockBlockedDoctor = ''
  await gateway.setActive('doctors', '1', false, signal())
  expect((await gateway.getDoctor('1', signal())).active).toBe(false)
  await gateway.setActive('doctors', '1', true, signal())
  expect((await gateway.getDoctor('1', signal())).active).toBe(true)
})
