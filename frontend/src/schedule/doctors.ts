import type { AuthUser } from '@/auth/types'
import {
  DirectoryError,
  type DirectoryGateway,
  type Doctor,
} from '@/directory/model'

export async function loadScheduleDoctors(
  gateway: DirectoryGateway,
  user: AuthUser,
  signal: AbortSignal,
): Promise<Doctor[]> {
  const doctors: Doctor[] = []
  let page = 0
  let totalPages = 1
  while (page < totalPages) {
    signal.throwIfAborted()
    const result = await gateway.listDoctors(
      { search: '', page, pageSize: 100, active: 'all', specialtyId: '' },
      signal,
    )
    doctors.push(...result.items)
    totalPages = result.totalPages ?? Math.ceil(result.total / result.pageSize)
    page++
  }
  if (
    user.role === 'DOCTOR' &&
    (doctors.length !== 1 || doctors[0]?.userId !== user.id)
  ) {
    throw new DirectoryError('DOCTOR_PROFILE_REQUIRED')
  }
  return doctors
}
