import axios, { AxiosError } from 'axios'
import { afterEach, describe, expect, it } from 'vitest'
import {
  beginAuthentication,
  clearSession,
  establishSession,
} from '@/auth/session-store'
import { DirectoryError, directoryMessage } from '@/directory/model'
import {
  createMedicalServiceApi,
  decodeMedicalService,
  decodeMedicalServicePage,
} from '@/service-catalog/api'
import {
  MAX_SIGNED_BIGINT,
  MedicalServiceError,
  buildMedicalServicePatch,
  calculateRemainingVnd,
  formatVndCurrency,
  formatVndGrouped,
  medicalServiceMessage,
  normalizeServiceCode,
  parseVndInput,
  validateMedicalServiceDraft,
  type MedicalService,
} from '@/service-catalog/model'

const sampleDto = {
  id: '1',
  code: 'GENERAL_CHECKUP',
  name: 'Khám tổng quát',
  specialtyId: '2',
  priceVnd: '300000',
  depositVnd: '50000',
  slotMinutes: 30,
  isActive: true,
  version: 0,
}

function login(
  role: 'ADMIN' | 'RECEPTIONIST' | 'DOCTOR' | 'PATIENT' = 'ADMIN',
  id = '10',
) {
  establishSession(beginAuthentication(), 'synthetic-token', {
    id,
    role,
    fullName: `Synthetic ${role}`,
    email: `${role.toLowerCase()}@example.invalid`,
  })
}

afterEach(() => {
  clearSession()
})

describe('FR-16 Medical Service model & exact BigInt money arithmetic (FE-MS08–FE-MS10)', () => {
  it('parses and formats exact BigInt VND values without Number precision loss', () => {
    expect(parseVndInput('0')).toBe('0')
    expect(parseVndInput('000')).toBe('0')
    expect(parseVndInput('300000')).toBe('300000')
    expect(parseVndInput('300.000')).toBe('300000')
    expect(parseVndInput('300,000')).toBe('300000')
    expect(parseVndInput('1 200 000')).toBe('1200000')
    expect(parseVndInput(MAX_SIGNED_BIGINT.toString())).toBe(
      '9223372036854775807',
    )

    // Rejects overflow, decimals, negatives, garbage
    expect(parseVndInput('9223372036854775808')).toBeNull()
    expect(parseVndInput('300.5')).toBeNull()
    expect(parseVndInput('-100')).toBeNull()
    expect(parseVndInput('abc')).toBeNull()
    expect(parseVndInput('')).toBeNull()

    expect(formatVndGrouped('9223372036854775807')).toBe(
      '9.223.372.036.854.775.807',
    )
    expect(formatVndCurrency('300000')).toBe('300.000 ₫')
    expect(
      calculateRemainingVnd('9223372036854775807', '9223372036854775800'),
    ).toBe('7')
    expect(calculateRemainingVnd('0', '0')).toBe('0')
    expect(calculateRemainingVnd('100000', '150000')).toBeNull()
  })

  it('validates code normalization, name, specialty, deposit <= price, and slotMinutes 15/30/60', () => {
    expect(normalizeServiceCode('  general_checkup ')).toBe('GENERAL_CHECKUP')

    expect(
      validateMedicalServiceDraft({
        code: 'free_visit',
        name: 'Tư vấn miễn phí',
        specialtyId: '1',
        priceVnd: '0',
        depositVnd: '0',
        slotMinutes: 15,
        isActive: true,
      }),
    ).toEqual({})

    const invalid = validateMedicalServiceDraft({
      code: '_BAD',
      name: '   ',
      specialtyId: '0',
      priceVnd: '100000',
      depositVnd: '200000',
      slotMinutes: 45,
      isActive: true,
    })
    expect(invalid.code).toBeTruthy()
    expect(invalid.name).toBeTruthy()
    expect(invalid.specialtyId).toBeTruthy()
    expect(invalid.depositVnd).toContain('không được vượt quá')
    expect(invalid.slotMinutes).toContain('15, 30 hoặc 60')
  })

  it('builds minimal PATCH payload and returns null when nothing changed', () => {
    const base: MedicalService = { ...sampleDto, slotMinutes: 30 }
    expect(
      buildMedicalServicePatch(base, {
        code: 'general_checkup',
        name: 'Khám tổng quát',
        specialtyId: '2',
        priceVnd: '300.000',
        depositVnd: '50.000',
        slotMinutes: 30,
        isActive: true,
      }),
    ).toBeNull()

    expect(
      buildMedicalServicePatch(base, {
        code: 'GENERAL_CHECKUP',
        name: 'Khám tổng quát',
        specialtyId: '2',
        priceVnd: '350.000',
        depositVnd: '70.000',
        slotMinutes: 30,
        isActive: true,
      }),
    ).toEqual({
      priceVnd: '350000',
      depositVnd: '70000',
      expectedVersion: 0,
    })
  })
})

describe('FR-16 Medical Service API contract decoder & HTTP transport', () => {
  it('decodes valid DTO/PageResponse and rejects malformed or numeric money fields', () => {
    expect(decodeMedicalService(sampleDto)).toEqual(sampleDto)
    expect(
      decodeMedicalServicePage(
        {
          data: {
            items: [sampleDto],
            page: 0,
            size: 20,
            totalElements: 1,
            totalPages: 1,
          },
        },
        { page: 0, size: 20 },
      ).items,
    ).toHaveLength(1)

    // Must reject Number priceVnd/depositVnd and deposit > price
    expect(() =>
      decodeMedicalService({ ...sampleDto, priceVnd: 300000 }),
    ).toThrow(MedicalServiceError)
    expect(() =>
      decodeMedicalService({ ...sampleDto, depositVnd: '400000' }),
    ).toThrow(MedicalServiceError)
    expect(() =>
      decodeMedicalService({ ...sampleDto, slotMinutes: 20 }),
    ).toThrow(MedicalServiceError)
  })

  it('sends canonical integer strings on POST/PATCH and blocks PATCH with only expectedVersion', async () => {
    login('ADMIN')
    const captured: {
      method?: string
      url?: string
      body?: unknown
      params?: unknown
    }[] = []
    const client = axios.create({
      adapter: async (config) => {
        captured.push({
          method: config.method,
          url: config.url,
          body: config.data ? JSON.parse(config.data) : undefined,
          params: config.params,
        })
        if (config.method === 'get') {
          return {
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
            data: {
              data: {
                items: [sampleDto],
                page: 0,
                size: 100,
                totalElements: 1,
                totalPages: 1,
              },
            },
          }
        }
        return {
          status: config.method === 'post' ? 201 : 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            data: { ...sampleDto, version: config.method === 'patch' ? 1 : 0 },
          },
        }
      },
    })
    const api = createMedicalServiceApi(client)

    // List clamps size <= 100 and forwards q, specialtyId, isActive
    await api.list({
      q: 'checkup',
      specialtyId: '2',
      active: 'active',
      page: 0,
      size: 200,
    })
    expect(captured[0]).toMatchObject({
      method: 'get',
      url: '/api/v1/medical-services',
      params: {
        q: 'checkup',
        specialtyId: '2',
        isActive: true,
        page: 0,
        size: 100,
      },
    })

    // POST sends canonical string prices
    await api.create({
      code: ' general_checkup ',
      name: ' Khám tổng quát ',
      specialtyId: '2',
      priceVnd: '300.000',
      depositVnd: '50.000',
      slotMinutes: 30,
      isActive: true,
    })
    expect(captured[1].body).toEqual({
      code: 'GENERAL_CHECKUP',
      name: 'Khám tổng quát',
      specialtyId: '2',
      priceVnd: '300000',
      depositVnd: '50000',
      slotMinutes: 30,
      isActive: true,
    })
    expect(typeof (captured[1].body as Record<string, unknown>).priceVnd).toBe(
      'string',
    )

    // PATCH with only expectedVersion is rejected locally without hitting network
    await expect(api.patch('1', { expectedVersion: 0 })).rejects.toMatchObject({
      code: 'NO_CHANGES',
    })
    expect(captured).toHaveLength(2)

    // Valid PATCH
    await api.patch('1', { priceVnd: '350000', expectedVersion: 0 })
    expect(captured[2]).toMatchObject({
      method: 'patch',
      url: '/api/v1/medical-services/1',
      body: { priceVnd: '350000', expectedVersion: 0 },
    })
  })

  it('maps MEDICAL_SERVICE_CODE_EXISTS, MEDICAL_SERVICE_CONFLICT, SERVICE_CODE_EXISTS, SPECIALTY_INACTIVE, VERSION_CONFLICT, and SPECIALTY_HAS_ACTIVE_SERVICES', async () => {
    login('ADMIN')
    for (const [code, field] of [
      ['MEDICAL_SERVICE_CODE_EXISTS', 'code'],
      ['SERVICE_CODE_EXISTS', 'code'],
      ['MEDICAL_SERVICE_CONFLICT', null],
      ['SPECIALTY_INACTIVE', 'specialtyId'],
      ['VERSION_CONFLICT', null],
    ] as const) {
      const client = axios.create({
        adapter: async (config) => {
          throw new AxiosError(
            'Conflict',
            'ERR_BAD_REQUEST',
            config,
            undefined,
            {
              status: 409,
              statusText: 'Conflict',
              headers: {},
              config,
              data: {
                type: 'about:blank',
                title: 'Conflict',
                status: 409,
                code,
              },
            },
          )
        },
      })
      const api = createMedicalServiceApi(client)
      try {
        await api.patch('1', { name: 'Updated', expectedVersion: 0 })
        expect.unreachable('should throw')
      } catch (err) {
        expect(err).toBeInstanceOf(MedicalServiceError)
        const e = err as MedicalServiceError
        expect(e.code).toBe(code)
        expect(e.status).toBe(409)
        if (field) expect(e.fields[field]).toBeTruthy()
        expect(medicalServiceMessage(e).length).toBeGreaterThan(10)
      }
    }

    // FE-MS14 specialty deactivation error mapping
    expect(
      directoryMessage(
        new DirectoryError('SPECIALTY_HAS_ACTIVE_SERVICES', 409),
      ),
    ).toContain('dịch vụ khám đang hoạt động')
  })

  it('aborts stale responses when session changes mid-flight (FE-MS15)', async () => {
    login('ADMIN', '10')
    const client = axios.create({
      adapter: async (config) => {
        login('RECEPTIONIST', '20')
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: { data: sampleDto },
        }
      },
    })
    const api = createMedicalServiceApi(client)
    await expect(api.get('1')).rejects.toThrow(/Session changed/)
  })
})
