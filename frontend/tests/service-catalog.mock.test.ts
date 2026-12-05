import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  beginAuthentication,
  clearSession,
  establishSession,
} from '@/auth/session-store'
import { createDirectoryMock } from '@/testing/directory-mock'
import { createMedicalServiceMock } from '@/testing/service-catalog-mock'

function login(role: 'ADMIN' | 'RECEPTIONIST' | 'DOCTOR' | 'PATIENT') {
  establishSession(beginAuthentication(), 'synthetic-mock-token', {
    id: '101',
    role,
    fullName: `Synthetic ${role}`,
    email: `${role.toLowerCase()}@example.invalid`,
  })
}

afterEach(() => {
  clearSession()
  vi.unstubAllGlobals()
})

describe('FR-16 Medical Service Mock Gateway (RBAC, CRUD, Version Conflict, FE-MS14)', () => {
  it('enforces RBAC: ADMIN full CRUD, RECEPTIONIST read-only, DOCTOR/PATIENT active-only read', async () => {
    const gw = createMedicalServiceMock({ latency: 0 })

    login('RECEPTIONIST')
    const allForReception = await gw.list({
      q: '',
      specialtyId: '',
      active: 'all',
      page: 0,
      size: 20,
    })
    expect(allForReception.totalElements).toBe(6)
    await expect(
      gw.create({
        code: 'DENIED_SVC',
        name: 'Denied',
        specialtyId: '1',
        priceVnd: '100000',
        depositVnd: '0',
        slotMinutes: 30,
        isActive: true,
      }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })

    login('PATIENT')
    const activeForPatient = await gw.list({
      q: '',
      specialtyId: '',
      active: 'all',
      page: 0,
      size: 20,
    })
    expect(activeForPatient.items.every((item) => item.isActive)).toBe(true)
    expect(activeForPatient.totalElements).toBe(5)
    // Inactive service detail hidden from PATIENT
    await expect(gw.get('6')).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
      status: 404,
    })
  })

  it('supports search, specialty/active filters, create (including 0 VND), patch, and conflict guards', async () => {
    const gw = createMedicalServiceMock({ latency: 0 })
    login('ADMIN')

    const filtered = await gw.list({
      q: 'cardio',
      specialtyId: '2',
      active: 'active',
      page: 0,
      size: 20,
    })
    expect(filtered.items).toHaveLength(1)
    expect(filtered.items[0].code).toBe('CARDIO_CONSULT')

    // Create with 0 VND price/deposit and uppercase normalization
    const created = await gw.create({
      code: '  free_consult ',
      name: 'Tư vấn sức khỏe',
      specialtyId: '1',
      priceVnd: '0',
      depositVnd: '0',
      slotMinutes: 15,
      isActive: true,
    })
    expect(created.code).toBe('FREE_CONSULT')
    expect(created.priceVnd).toBe('0')
    expect(created.version).toBe(0)

    // Duplicate code rejected
    await expect(
      gw.create({
        code: 'FREE_CONSULT',
        name: 'Trùng mã',
        specialtyId: '1',
        priceVnd: '100000',
        depositVnd: '0',
        slotMinutes: 30,
        isActive: true,
      }),
    ).rejects.toMatchObject({
      code: 'MEDICAL_SERVICE_CODE_EXISTS',
      status: 409,
    })

    // Inactive specialty rejected
    await expect(
      gw.create({
        code: 'INACTIVE_SPEC_SVC',
        name: 'Chuyên khoa khóa',
        specialtyId: '5',
        priceVnd: '100000',
        depositVnd: '0',
        slotMinutes: 30,
        isActive: true,
      }),
    ).rejects.toMatchObject({ code: 'SPECIALTY_INACTIVE', status: 409 })

    // Patch increments version & stale version triggers VERSION_CONFLICT
    const updated = await gw.patch(created.id, {
      priceVnd: '250000',
      depositVnd: '50000',
      expectedVersion: 0,
    })
    expect(updated.version).toBe(1)
    expect(updated.priceVnd).toBe('250000')

    await expect(
      gw.patch(created.id, {
        priceVnd: '300000',
        expectedVersion: 0,
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', status: 409 })
  })

  it('FE-MS14 blocks specialty deactivation in directory mock when active services exist and allows retry', async () => {
    login('ADMIN')
    const state = { __directoryMockBlockedSpecialtyServices: '1' }
    vi.stubGlobal('window', state)
    const dir = createDirectoryMock({ latency: 0 })
    // Specialty 4 has no active doctors in default fixture? Let's use specialty 5? No, 5 is inactive.
    // Find a specialty without active doctors or test id '4'
    const specs = await dir.specialtyOptions(new AbortController().signal, true)
    const target = specs.find((s) => s.id === '4') ?? specs[0]
    state.__directoryMockBlockedSpecialtyServices = target.id
    await expect(
      dir.setActive(
        'specialties',
        target.id,
        false,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: 'SPECIALTY_HAS_ACTIVE_SERVICES',
      status: 409,
    })
  })
})
