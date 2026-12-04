import { getAuthSnapshot } from '@/auth/session-store'
import {
  MedicalServiceError,
  isAllowedSlotMinutes,
  normalizeServiceCode,
  parseVndInput,
  serviceConflictFields,
  validBigIntId,
  validCanonicalVnd,
  validateMedicalServiceDraft,
  type MedicalService,
  type MedicalServiceDraft,
  type MedicalServiceGateway,
  type MedicalServicePatch,
  type MedicalServiceQuery,
} from '@/service-catalog/model'

// DEV-ONLY SYNTHETIC FIXTURE: aligns with S4-03-FE frozen contract. Never bundled in production builds.
const INITIAL_SERVICES: MedicalService[] = [
  {
    id: '1',
    code: 'GENERAL_CHECKUP',
    name: 'Khám nội tổng quát',
    specialtyId: '1',
    priceVnd: '300000',
    depositVnd: '50000',
    slotMinutes: 30,
    isActive: true,
    version: 0,
  },
  {
    id: '2',
    code: 'CARDIO_CONSULT',
    name: 'Khám chuyên khoa Tim mạch',
    specialtyId: '2',
    priceVnd: '450000',
    depositVnd: '100000',
    slotMinutes: 30,
    isActive: true,
    version: 1,
  },
  {
    id: '3',
    code: 'PEDIATRIC_VISIT',
    name: 'Khám Nhi khoa định kỳ',
    specialtyId: '4',
    priceVnd: '250000',
    depositVnd: '0',
    slotMinutes: 30,
    isActive: true,
    version: 0,
  },
  {
    id: '4',
    code: 'DERM_FOLLOWUP',
    name: 'Tái khám Da liễu',
    specialtyId: '4',
    priceVnd: '200000',
    depositVnd: '50000',
    slotMinutes: 15,
    isActive: true,
    version: 0,
  },
  {
    id: '5',
    code: 'FULL_SCREENING_60',
    name: 'Tư vấn tầm soát chuyên sâu',
    specialtyId: '1',
    priceVnd: '1200000',
    depositVnd: '300000',
    slotMinutes: 60,
    isActive: true,
    version: 2,
  },
  {
    id: '6',
    code: 'LEGACY_ENT_FREE',
    name: 'Tư vấn sức khỏe cộng đồng',
    specialtyId: '1',
    priceVnd: '0',
    depositVnd: '0',
    slotMinutes: 15,
    isActive: false,
    version: 0,
  },
]

// Matches inactive specialty fixture id '5' in directory-mock.ts (DEMO · Chuyên khoa 05).
const DEFAULT_INACTIVE_SPECIALTIES = new Set<string>(['5'])

export function createMedicalServiceMock({
  latency = 60,
  inactiveSpecialtyIds = DEFAULT_INACTIVE_SPECIALTIES,
}: {
  latency?: number
  inactiveSpecialtyIds?: ReadonlySet<string>
} = {}): MedicalServiceGateway {
  const items: MedicalService[] = INITIAL_SERVICES.map((item) => ({ ...item }))
  let nextId = 100

  async function wait(signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (latency > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, latency)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            reject(new DOMException('Aborted', 'AbortError'))
          },
          { once: true },
        )
      })
    }
    if (typeof window !== 'undefined' && window.__serviceCatalogMockGate) {
      window.__serviceCatalogMockGate.calls++
      await window.__serviceCatalogMockGate.wait
    }
    signal?.throwIfAborted()
  }

  async function access(signal: AbortSignal | undefined, adminOnly: boolean) {
    const initial = getAuthSnapshot()
    await wait(signal)
    const current = getAuthSnapshot()
    if (
      current.version !== initial.version ||
      current.user?.id !== initial.user?.id
    ) {
      throw new DOMException('Session changed', 'AbortError')
    }
    if (current.status !== 'authenticated' || !current.user) {
      throw new MedicalServiceError('UNAUTHENTICATED', 401)
    }
    if (typeof window !== 'undefined' && window.__serviceCatalogMockFault) {
      const fault = window.__serviceCatalogMockFault
      if (fault === 401) throw new MedicalServiceError('UNAUTHENTICATED', 401)
      if (fault === 403) throw new MedicalServiceError('ACCESS_DENIED', 403)
      if (fault === 500) throw new MedicalServiceError('INTERNAL_ERROR', 500)
    }
    if (adminOnly && current.user.role !== 'ADMIN') {
      throw new MedicalServiceError('ACCESS_DENIED', 403)
    }
    return current.user
  }

  function isSpecialtyInactive(specialtyId: string) {
    if (
      typeof window !== 'undefined' &&
      window.__serviceCatalogInactiveSpecialties?.includes(specialtyId)
    ) {
      return true
    }
    return inactiveSpecialtyIds.has(specialtyId)
  }

  function withOverrides(item: MedicalService): MedicalService {
    if (
      typeof window !== 'undefined' &&
      window.__serviceCatalogMockOverrides?.[item.id]
    ) {
      return { ...item, ...window.__serviceCatalogMockOverrides[item.id] }
    }
    return { ...item }
  }

  return {
    mode: 'mock',
    async list(query: MedicalServiceQuery, signal?: AbortSignal) {
      const user = await access(signal, false)
      const q = query.q.trim().toLowerCase()
      const onlyActiveForRole =
        user.role === 'DOCTOR' || user.role === 'PATIENT'
      const filtered = items
        .map(withOverrides)
        .filter((item) => {
          if (onlyActiveForRole && !item.isActive) return false
          if (query.active === 'active' && !item.isActive) return false
          if (query.active === 'inactive' && item.isActive) return false
          if (query.specialtyId && item.specialtyId !== query.specialtyId)
            return false
          if (
            q &&
            !item.code.toLowerCase().includes(q) &&
            !item.name.toLowerCase().includes(q)
          )
            return false
          return true
        })
        .sort((a, b) => Number(a.id) - Number(b.id))
      const page = Math.max(0, Math.floor(query.page))
      const size = Math.min(100, Math.max(1, Math.floor(query.size)))
      const start = page * size
      return {
        items: filtered.slice(start, start + size).map((item) => ({ ...item })),
        page,
        size,
        totalElements: filtered.length,
        totalPages: Math.ceil(filtered.length / size),
      }
    },

    async get(id: string, signal?: AbortSignal) {
      const user = await access(signal, false)
      if (!validBigIntId(id)) {
        throw new MedicalServiceError('RESOURCE_NOT_FOUND', 404)
      }
      const foundRaw = items.find((item) => item.id === id)
      const found = foundRaw ? withOverrides(foundRaw) : undefined
      if (
        !found ||
        ((user.role === 'DOCTOR' || user.role === 'PATIENT') && !found.isActive)
      ) {
        throw new MedicalServiceError('RESOURCE_NOT_FOUND', 404)
      }
      return found
    },

    async create(draft: MedicalServiceDraft, signal?: AbortSignal) {
      await access(signal, true)
      const errors = validateMedicalServiceDraft(draft)
      if (Object.keys(errors).length > 0) {
        throw new MedicalServiceError('VALIDATION_FAILED', 400, errors)
      }
      const code = normalizeServiceCode(draft.code)
      if (items.some((item) => item.code === code)) {
        throw new MedicalServiceError(
          'MEDICAL_SERVICE_CODE_EXISTS',
          409,
          serviceConflictFields('MEDICAL_SERVICE_CODE_EXISTS'),
        )
      }
      if (isSpecialtyInactive(draft.specialtyId)) {
        throw new MedicalServiceError(
          'SPECIALTY_INACTIVE',
          409,
          serviceConflictFields('SPECIALTY_INACTIVE'),
        )
      }
      const created: MedicalService = {
        id: String(nextId++),
        code,
        name: draft.name.trim(),
        specialtyId: draft.specialtyId,
        priceVnd: parseVndInput(draft.priceVnd)!,
        depositVnd: parseVndInput(draft.depositVnd)!,
        slotMinutes: draft.slotMinutes as 15 | 30 | 60,
        isActive: draft.isActive,
        version: 0,
      }
      items.push(created)
      return { ...created }
    },

    async patch(
      id: string,
      payload: MedicalServicePatch,
      signal?: AbortSignal,
    ) {
      await access(signal, true)
      if (!validBigIntId(id)) {
        throw new MedicalServiceError('RESOURCE_NOT_FOUND', 404)
      }
      const target = items.find((item) => item.id === id)
      if (!target) {
        throw new MedicalServiceError('RESOURCE_NOT_FOUND', 404)
      }
      const keys = Object.keys(payload).filter(
        (key) =>
          key !== 'expectedVersion' &&
          payload[key as keyof MedicalServicePatch] !== undefined,
      )
      if (keys.length === 0) {
        throw new MedicalServiceError('NO_CHANGES', 400)
      }
      if (
        typeof window !== 'undefined' &&
        window.__serviceCatalogForceConflictId === id
      ) {
        delete window.__serviceCatalogForceConflictId
        target.version += 1
        target.priceVnd = (BigInt(target.priceVnd) + 25000n).toString()
        throw new MedicalServiceError('VERSION_CONFLICT', 409)
      }
      if (payload.expectedVersion !== target.version) {
        throw new MedicalServiceError('VERSION_CONFLICT', 409)
      }

      const nextCode =
        payload.code !== undefined
          ? normalizeServiceCode(payload.code)
          : target.code
      const nextName =
        payload.name !== undefined ? payload.name.trim() : target.name
      const nextSpecialtyId = payload.specialtyId ?? target.specialtyId
      const nextPrice = payload.priceVnd ?? target.priceVnd
      const nextDeposit = payload.depositVnd ?? target.depositVnd
      const nextSlot = payload.slotMinutes ?? target.slotMinutes
      const nextActive = payload.isActive ?? target.isActive

      if (!validCanonicalVnd(nextPrice) || !validCanonicalVnd(nextDeposit)) {
        throw new MedicalServiceError('VALIDATION_FAILED', 400)
      }
      if (!isAllowedSlotMinutes(nextSlot)) {
        throw new MedicalServiceError('VALIDATION_FAILED', 400, {
          slotMinutes: 'Thời lượng khám chỉ hỗ trợ 15, 30 hoặc 60 phút.',
        })
      }
      const errors = validateMedicalServiceDraft({
        code: nextCode,
        name: nextName,
        specialtyId: nextSpecialtyId,
        priceVnd: nextPrice,
        depositVnd: nextDeposit,
        slotMinutes: nextSlot,
        isActive: nextActive,
      })
      if (Object.keys(errors).length > 0) {
        throw new MedicalServiceError('VALIDATION_FAILED', 400, errors)
      }
      if (
        nextCode !== target.code &&
        items.some((item) => item.id !== id && item.code === nextCode)
      ) {
        throw new MedicalServiceError(
          'MEDICAL_SERVICE_CODE_EXISTS',
          409,
          serviceConflictFields('MEDICAL_SERVICE_CODE_EXISTS'),
        )
      }
      if (
        (nextSpecialtyId !== target.specialtyId ||
          (nextActive && !target.isActive)) &&
        isSpecialtyInactive(nextSpecialtyId)
      ) {
        throw new MedicalServiceError(
          'SPECIALTY_INACTIVE',
          409,
          serviceConflictFields('SPECIALTY_INACTIVE'),
        )
      }

      target.code = nextCode
      target.name = nextName
      target.specialtyId = nextSpecialtyId
      target.priceVnd = nextPrice
      target.depositVnd = nextDeposit
      target.slotMinutes = nextSlot
      target.isActive = nextActive
      target.version += 1
      return { ...target }
    },
  }
}

declare global {
  interface Window {
    __serviceCatalogMockFault?: 0 | 401 | 403 | 500
    __serviceCatalogForceConflictId?: string
    __serviceCatalogInactiveSpecialties?: string[]
    __serviceCatalogMockOverrides?: Record<
      string,
      Partial<
        Pick<
          MedicalService,
          'priceVnd' | 'depositVnd' | 'slotMinutes' | 'isActive' | 'version'
        >
      >
    >
    __serviceCatalogMockGate?: { wait: Promise<void>; calls: number }
  }
}
