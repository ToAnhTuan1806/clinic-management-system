import { afterEach, describe, expect, it, vi } from 'vitest'
import axios, { type InternalAxiosRequestConfig } from 'axios'
import { installAuthInterceptors } from '../src/auth/http'
import {
  beginAuthentication,
  clearSession,
  establishSession,
} from '../src/auth/session-store'

describe('API request target security', () => {
  it('rejects request-level origin overrides before invoking the transport or sending Bearer', async () => {
    let calls = 0
    const client = axios.create({
      baseURL: 'https://assigned.example.invalid',
      adapter: async (config) => {
        calls++
        return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
      },
    })
    installAuthInterceptors(client, () => true)
    establishSession(beginAuthentication(), 'synthetic-memory-only', {
      id: '123',
      email: 'api-origin@example.invalid',
      fullName: 'Synthetic',
      role: 'PATIENT',
    })
    try {
      await expect(
        client.get('/api/v1/auth/me', {
          baseURL: 'https://other.example.invalid',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_API_TARGET' })
      await expect(
        client.get('https://other.example.invalid/api/v1/auth/me'),
      ).rejects.toMatchObject({ code: 'INVALID_API_TARGET' })
      await expect(client.get('/assets/not-api.js')).rejects.toMatchObject({
        code: 'INVALID_API_TARGET',
      })
      await expect(
        client.get('https://user:pass@assigned.example.invalid/api/v1/auth/me'),
      ).rejects.toMatchObject({ code: 'INVALID_API_TARGET' })
      expect(calls).toBe(0)
      const response = await client.post(
        '/api/v1/auth/login',
        {},
        { authMode: 'public', headers: { Authorization: 'Bearer synthetic' } },
      )
      expect(response.config.headers.has('Authorization')).toBe(false)
    } finally {
      clearSession()
    }
  })
})

describe('Explicit API origin gateway selection', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it.each([
    [
      'explicit production origin',
      true,
      'https://api.example.invalid',
      'https://api.example.invalid',
    ],
    [
      'explicit development origin',
      false,
      'http://127.0.0.1:8080',
      'http://127.0.0.1:8080',
    ],
    ['unconfigured development', false, '', undefined],
  ])(
    '%s reaches every configured gateway without a pending fallback',
    async (_name, production, explicit, expectedOrigin) => {
      vi.resetModules()
      vi.stubGlobal('window', {
        location: { origin: 'https://assigned.example.invalid' },
      })
      vi.stubEnv('PROD', production)
      vi.stubEnv('DEV', !production)
      vi.stubEnv('VITE_API_BASE_URL', explicit)
      vi.stubEnv('VITE_D13_API_READY', 'true')
      for (const domain of [
        'AUTH',
        'DIRECTORY',
        'SCHEDULE',
        'BOOKING',
        'PROFILE',
        'PATIENT',
        'SERVICE_CATALOG',
        'CHECKOUT',
        'PAYMENT',
        'FINANCE',
        'HISTORY',
        'PRESCRIPTION',
      ]) {
        vi.stubEnv(`VITE_${domain}_MOCK`, 'false')
      }
      for (const domain of ['CHECKOUT', 'PAYMENT', 'FINANCE'])
        vi.stubEnv(`VITE_${domain}_ENABLED`, 'false')

      const { apiClient } = await import('../src/lib/api-client')
      const { authApi } = await import('../src/auth/api')
      const { directoryGateway } = await import('../src/directory/gateway')
      const { scheduleGateway } = await import('../src/schedule/gateway')
      const { bookingGateway } = await import('../src/booking/gateway')
      const { profileGateway } = await import('../src/profile/gateway')
      const { patientGateway } = await import('../src/patient/gateway')
      const { medicalServiceGateway } =
        await import('../src/service-catalog/gateway')
      const { checkoutGateway } = await import('../src/checkout/gateway')
      const { paymentGateway } = await import('../src/payment/gateway')
      const { billingGateway } = await import('../src/billing/gateway')
      const { refundGateway } = await import('../src/refunds/gateway')
      const { financeGateway } = await import('../src/finance/gateway')
      const { historyGateway } = await import('../src/history/gateway')
      const { prescriptionGateway } =
        await import('../src/prescription/gateway')
      const { operationsApi } = await import('../src/operations/api')
      const { createExaminationApi } = await import('../src/examination/api')
      const session = await import('../src/auth/session-store')
      expect(apiClient.defaults.baseURL).toBe(expectedOrigin)
      for (const gateway of [
        directoryGateway,
        scheduleGateway,
        bookingGateway,
        profileGateway,
        patientGateway,
        medicalServiceGateway,
        checkoutGateway,
        paymentGateway,
        billingGateway,
        refundGateway,
        financeGateway,
      ]) {
        expect(gateway.mode).toBe(expectedOrigin ? 'real' : 'pending')
      }
      expect(historyGateway.mode).toBe('real')
      expect(prescriptionGateway.mode).toBe('real')
      expect(operationsApi.ready).toBe(true)
      const requests: InternalAxiosRequestConfig[] = []
      apiClient.defaults.adapter = async (config) => {
        requests.push(config)
        throw new axios.AxiosError(
          'Synthetic transport failure',
          'ERR_NETWORK',
          config,
        )
      }
      session.establishSession(
        session.beginAuthentication(),
        'synthetic-memory-only',
        {
          id: '123',
          email: 'api-origin@example.invalid',
          fullName: 'Synthetic',
          role: 'ADMIN',
        },
      )
      const range = { from: '2026-12-01', to: '2026-12-05' }
      const signal = new AbortController().signal
      try {
        for (const read of [
          () => authApi.me(),
          () => directoryGateway.getDoctor('1'),
          () => scheduleGateway.getSchedule('1'),
          () => bookingGateway.getAppointment('1'),
          () => profileGateway.getProfile(),
          () => patientGateway.getPatient('1'),
          () => medicalServiceGateway.get('1'),
          () => prescriptionGateway.get('1', signal),
          () => checkoutGateway.get('1'),
          () => paymentGateway.getByAppointment('1'),
          () => billingGateway.getByAppointment('1'),
          () => refundGateway.listByAppointment('1'),
          () => financeGateway.getFinancialReport(range),
          () => createExaminationApi(apiClient).byAppointment('1', signal),
          () => operationsApi.summary(range),
          () => operationsApi.notifications(),
        ]) {
          const before = requests.length
          await expect(read()).rejects.toBeDefined()
          expect(requests.length - before).toBe(expectedOrigin ? 1 : 0)
        }
        session.establishSession(
          session.beginAuthentication(),
          'synthetic-memory-only',
          {
            id: '456',
            email: 'api-origin-doctor@example.invalid',
            fullName: 'Synthetic',
            role: 'DOCTOR',
          },
        )
        const before = requests.length
        await expect(
          historyGateway.list(
            '1',
            { page: 0, search: '', from: '', to: '', publication: 'ALL' },
            signal,
          ),
        ).rejects.toBeDefined()
        expect(requests.length - before).toBe(expectedOrigin ? 1 : 0)
        for (const config of requests) {
          expect(config.baseURL).toBe(expectedOrigin)
          expect(new URL(config.url!, config.baseURL).origin).toBe(
            expectedOrigin,
          )
          expect(config.headers.get('Authorization')).toBe(
            'Bearer synthetic-memory-only',
          )
        }
      } finally {
        session.clearSession()
      }
    },
  )
})
