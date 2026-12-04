import axios, { type AxiosInstance } from 'axios'
import { getAuthSnapshot } from '@/auth/session-store'
import { normalizeAuthError } from '@/auth/errors'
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
  type MedicalServiceField,
  type MedicalServiceFieldErrors,
  type MedicalServiceGateway,
  type MedicalServicePage,
  type MedicalServicePatch,
  type MedicalServiceQuery,
} from './model'

const invalid = (): never => {
  throw new MedicalServiceError('INVALID_SERVICE_RESPONSE')
}

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid()

const asString = (value: unknown) =>
  typeof value === 'string' ? value : invalid()

const asBoolean = (value: unknown) =>
  typeof value === 'boolean' ? value : invalid()

const asNonNegInt = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid()

const exactKeys = (row: Record<string, unknown>, keys: string[]) => {
  if (Object.keys(row).sort().join(',') !== keys.sort().join(',')) invalid()
}

export function decodeMedicalService(value: unknown): MedicalService {
  const row = asObject(value)
  exactKeys(row, [
    'id',
    'code',
    'name',
    'specialtyId',
    'priceVnd',
    'depositVnd',
    'slotMinutes',
    'isActive',
    'version',
  ])
  const id = validBigIntId(row.id) ? row.id : invalid()
  const code = asString(row.code)
  const name = asString(row.name)
  const specialtyId = validBigIntId(row.specialtyId)
    ? row.specialtyId
    : invalid()
  const priceVnd = validCanonicalVnd(row.priceVnd) ? row.priceVnd : invalid()
  const depositVnd = validCanonicalVnd(row.depositVnd)
    ? row.depositVnd
    : invalid()
  if (BigInt(depositVnd) > BigInt(priceVnd)) invalid()
  const slotMinutes = isAllowedSlotMinutes(row.slotMinutes)
    ? row.slotMinutes
    : invalid()
  const isActive = asBoolean(row.isActive)
  const version = asNonNegInt(row.version)
  return {
    id,
    code,
    name,
    specialtyId,
    priceVnd,
    depositVnd,
    slotMinutes,
    isActive,
    version,
  }
}

export function decodeMedicalServicePage(
  body: unknown,
  requested: { page: number; size: number },
): MedicalServicePage {
  const envelope = asObject(body)
  const row = asObject(envelope.data)
  exactKeys(row, ['items', 'page', 'size', 'totalElements', 'totalPages'])
  const page = asNonNegInt(row.page)
  const size = asNonNegInt(row.size)
  const totalElements = asNonNegInt(row.totalElements)
  const totalPages = asNonNegInt(row.totalPages)
  if (
    !Array.isArray(row.items) ||
    size < 1 ||
    size > 100 ||
    row.items.length > size ||
    page !== requested.page ||
    size !== requested.size ||
    totalPages !== Math.ceil(totalElements / size)
  ) {
    invalid()
  }
  return {
    items: (row.items as unknown[]).map(decodeMedicalService),
    page,
    size,
    totalElements,
    totalPages,
  }
}

const serverFieldMessages: Record<MedicalServiceField, string> = {
  code: 'Mã dịch vụ không hợp lệ.',
  name: 'Tên dịch vụ không hợp lệ.',
  specialtyId: 'Chuyên khoa không hợp lệ.',
  priceVnd: 'Giá dịch vụ không hợp lệ.',
  depositVnd: 'Tiền đặt cọc không hợp lệ.',
  slotMinutes: 'Thời lượng khám chỉ hỗ trợ 15, 30 hoặc 60 phút.',
}

function mapApiError(error: unknown): MedicalServiceError {
  if (error instanceof MedicalServiceError) return error
  const normalized = normalizeAuthError(error)
  const fields: MedicalServiceFieldErrors = {
    ...serviceConflictFields(normalized.code),
  }
  if (axios.isAxiosError(error)) {
    const body = error.response?.data
    if (body && typeof body === 'object' && 'errors' in body) {
      const list = (body as { errors?: unknown }).errors
      if (Array.isArray(list)) {
        for (const item of list) {
          if (
            item &&
            typeof item === 'object' &&
            'field' in item &&
            typeof (item as { field?: unknown }).field === 'string'
          ) {
            const f = (item as { field: string }).field as MedicalServiceField
            if (Object.hasOwn(serverFieldMessages, f)) {
              fields[f] = serverFieldMessages[f]
            }
          }
        }
      }
    }
  }
  return new MedicalServiceError(normalized.code, normalized.status, fields)
}

function ensureSession(signal?: AbortSignal) {
  signal?.throwIfAborted()
  const session = getAuthSnapshot()
  if (session.status !== 'authenticated' || !session.user) {
    throw new MedicalServiceError('UNAUTHENTICATED', 401)
  }
  return { ...session, user: session.user }
}

function assertSameSession(
  initial: ReturnType<typeof ensureSession>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const current = getAuthSnapshot()
  if (
    current.version !== initial.version ||
    current.user?.id !== initial.user.id
  ) {
    throw new DOMException('Session changed', 'AbortError')
  }
}

export function createMedicalServiceApi(
  client: AxiosInstance,
): MedicalServiceGateway {
  async function run<T>(
    signal: AbortSignal | undefined,
    task: () => Promise<T>,
  ): Promise<T> {
    const session = ensureSession(signal)
    try {
      const result = await task()
      assertSameSession(session, signal)
      return result
    } catch (error) {
      if (signal?.aborted || error instanceof DOMException) throw error
      throw mapApiError(error)
    }
  }

  return {
    mode: 'real',
    list(query: MedicalServiceQuery, signal?: AbortSignal) {
      return run(signal, async () => {
        const page = Math.max(0, Math.floor(query.page))
        const size = Math.min(100, Math.max(1, Math.floor(query.size)))
        const params: Record<string, string | number | boolean> = {
          page,
          size,
        }
        const q = query.q.trim()
        if (q) params.q = q
        if (query.specialtyId && validBigIntId(query.specialtyId)) {
          params.specialtyId = query.specialtyId
        }
        if (query.active === 'active') params.isActive = true
        if (query.active === 'inactive') params.isActive = false
        const response = await client.get('/api/v1/medical-services', {
          params,
          signal,
        })
        return decodeMedicalServicePage(response.data, { page, size })
      })
    },
    get(id: string, signal?: AbortSignal) {
      return run(signal, async () => {
        if (!validBigIntId(id)) {
          throw new MedicalServiceError('RESOURCE_NOT_FOUND', 404)
        }
        const response = await client.get(`/api/v1/medical-services/${id}`, {
          signal,
        })
        return decodeMedicalService(asObject(response.data).data)
      })
    },
    create(draft: MedicalServiceDraft, signal?: AbortSignal) {
      return run(signal, async () => {
        const errors = validateMedicalServiceDraft(draft)
        if (Object.keys(errors).length > 0) {
          throw new MedicalServiceError('VALIDATION_FAILED', 400, errors)
        }
        const priceVnd = parseVndInput(draft.priceVnd)!
        const depositVnd = parseVndInput(draft.depositVnd)!
        const response = await client.post(
          '/api/v1/medical-services',
          {
            code: normalizeServiceCode(draft.code),
            name: draft.name.trim(),
            specialtyId: draft.specialtyId,
            priceVnd,
            depositVnd,
            slotMinutes: draft.slotMinutes,
            isActive: draft.isActive,
          },
          { signal },
        )
        return decodeMedicalService(asObject(response.data).data)
      })
    },
    patch(id: string, payload: MedicalServicePatch, signal?: AbortSignal) {
      return run(signal, async () => {
        if (!validBigIntId(id)) {
          throw new MedicalServiceError('RESOURCE_NOT_FOUND', 404)
        }
        if (
          typeof payload.expectedVersion !== 'number' ||
          !Number.isSafeInteger(payload.expectedVersion) ||
          payload.expectedVersion < 0
        ) {
          throw new MedicalServiceError('VALIDATION_FAILED', 400)
        }
        const body: Record<string, unknown> = {
          expectedVersion: payload.expectedVersion,
        }
        let fieldCount = 0
        if (payload.code !== undefined) {
          body.code = normalizeServiceCode(payload.code)
          fieldCount++
        }
        if (payload.name !== undefined) {
          body.name = payload.name.trim()
          fieldCount++
        }
        if (payload.specialtyId !== undefined) {
          body.specialtyId = payload.specialtyId
          fieldCount++
        }
        if (payload.priceVnd !== undefined) {
          if (!validCanonicalVnd(payload.priceVnd)) {
            throw new MedicalServiceError('VALIDATION_FAILED', 400, {
              priceVnd: 'Giá dịch vụ không hợp lệ.',
            })
          }
          body.priceVnd = payload.priceVnd
          fieldCount++
        }
        if (payload.depositVnd !== undefined) {
          if (!validCanonicalVnd(payload.depositVnd)) {
            throw new MedicalServiceError('VALIDATION_FAILED', 400, {
              depositVnd: 'Tiền đặt cọc không hợp lệ.',
            })
          }
          body.depositVnd = payload.depositVnd
          fieldCount++
        }
        if (payload.slotMinutes !== undefined) {
          if (!isAllowedSlotMinutes(payload.slotMinutes)) {
            throw new MedicalServiceError('VALIDATION_FAILED', 400, {
              slotMinutes: 'Thời lượng khám chỉ hỗ trợ 15, 30 hoặc 60 phút.',
            })
          }
          body.slotMinutes = payload.slotMinutes
          fieldCount++
        }
        if (payload.isActive !== undefined) {
          body.isActive = payload.isActive
          fieldCount++
        }
        if (fieldCount === 0) {
          throw new MedicalServiceError('NO_CHANGES', 400)
        }
        const response = await client.patch(
          `/api/v1/medical-services/${id}`,
          body,
          { signal },
        )
        return decodeMedicalService(asObject(response.data).data)
      })
    },
  }
}
