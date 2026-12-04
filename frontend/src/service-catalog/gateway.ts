import { apiClient } from '@/lib/api-client'
import { createMedicalServiceApi } from './api'
import { MedicalServiceError, type MedicalServiceGateway } from './model'

// Only an unconfigured API origin is pending. A failed real request never falls back to mock.
const unavailable = async (): Promise<never> => {
  throw new MedicalServiceError('API_NOT_CONFIGURED')
}

export const pendingMedicalServiceGateway: MedicalServiceGateway = {
  mode: 'pending',
  list: unavailable,
  get: unavailable,
  create: unavailable,
  patch: unavailable,
}

export const isMedicalServiceMock =
  import.meta.env.DEV && import.meta.env.VITE_SERVICE_CATALOG_MOCK === 'true'

export const medicalServiceGateway: MedicalServiceGateway = isMedicalServiceMock
  ? (await import('@/testing/service-catalog-mock')).createMedicalServiceMock()
  : apiClient.defaults.baseURL
    ? createMedicalServiceApi(apiClient)
    : pendingMedicalServiceGateway
