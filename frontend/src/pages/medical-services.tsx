import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Clock,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Search,
  Tag,
} from 'lucide-react'
import { useAuth } from '@/auth/context'
import { useSubmission } from '@/auth/use-submission'
import { EmptyState, LoadingState } from '@/components/page-states'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { directoryGateway } from '@/directory/gateway'
import type { Specialty } from '@/directory/model'
import { medicalServiceGateway } from '@/service-catalog/gateway'
import {
  ALLOWED_SLOT_MINUTES,
  MedicalServiceError,
  buildMedicalServicePatch,
  calculateRemainingVnd,
  canManageMedicalServices,
  formatVndCurrency,
  formatVndGrouped,
  medicalServiceMessage,
  normalizeServiceCode,
  parseVndInput,
  validateMedicalServiceDraft,
  type MedicalService,
  type MedicalServiceDraft,
  type MedicalServiceFieldErrors,
  type MedicalServicePage,
  type MedicalServiceQuery,
} from '@/service-catalog/model'

const PAGE_SIZE = 20

const emptyDraft = (defaultSpecialtyId = ''): MedicalServiceDraft => ({
  code: '',
  name: '',
  specialtyId: defaultSpecialtyId,
  priceVnd: '0',
  depositVnd: '0',
  slotMinutes: 30,
  isActive: true,
})

const draftFromService = (service: MedicalService): MedicalServiceDraft => ({
  code: service.code,
  name: service.name,
  specialtyId: service.specialtyId,
  priceVnd: formatVndGrouped(service.priceVnd),
  depositVnd: formatVndGrouped(service.depositVnd),
  slotMinutes: service.slotMinutes,
  isActive: service.isActive,
})

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

export default function MedicalServicesPage() {
  const { version } = useAuth()
  return <MedicalServicesWorkspace key={version} />
}

function MedicalServicesWorkspace() {
  const { user } = useAuth()
  const canManage = canManageMedicalServices(user)
  const isMock = medicalServiceGateway.mode === 'mock'

  const [query, setQuery] = useState<MedicalServiceQuery>({
    q: '',
    specialtyId: '',
    active: 'all',
    page: 0,
    size: PAGE_SIZE,
  })
  const [searchInput, setSearchInput] = useState('')
  const [revision, setRevision] = useState(0)

  const [specialties, setSpecialties] = useState<Specialty[]>([])
  const [resource, setResource] = useState<{
    key: string
    data?: MedicalServicePage
    error?: string
  } | null>(null)
  const [banner, setBanner] = useState('')
  const requestKey = `${query.q}|${query.specialtyId}|${query.active}|${query.page}|${query.size}|${revision}`
  const current = resource?.key === requestKey ? resource : null
  const loading = current === null
  const listError = current?.error ?? ''
  const pageData = current?.data ?? null

  // Create / Edit dialog state
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<MedicalService | null>(null)
  const [draft, setDraft] = useState<MedicalServiceDraft>(() => emptyDraft())
  const [fieldErrors, setFieldErrors] = useState<MedicalServiceFieldErrors>({})
  const [formError, setFormError] = useState('')
  const [versionConflict, setVersionConflict] = useState(false)
  const [reloadedLatest, setReloadedLatest] = useState<MedicalService | null>(
    null,
  )
  const [reloadingConflict, setReloadingConflict] = useState(false)

  // Active/Inactive confirmation dialog state
  const [toggleTarget, setToggleTarget] = useState<MedicalService | null>(null)
  const [toggleError, setToggleError] = useState('')
  const [toggleVersionConflict, setToggleVersionConflict] = useState(false)

  const { pending: submitting, run: runSubmit } = useSubmission()
  const listSequence = useRef(0)

  // Load specialties for filter + name display + form options
  useEffect(() => {
    const controller = new AbortController()
    void directoryGateway
      .specialtyOptions(controller.signal, false)
      .then((list) => {
        if (!controller.signal.aborted) setSpecialties(list)
      })
      .catch(() => {
        if (!controller.signal.aborted) setSpecialties([])
      })
    return () => controller.abort()
  }, [])

  const specialtyMap = useMemo(
    () => new Map(specialties.map((item) => [item.id, item])),
    [specialties],
  )

  const activeSpecialties = useMemo(
    () => specialties.filter((item) => item.active),
    [specialties],
  )

  const formSpecialties = useMemo(() => {
    if (!editing) return activeSpecialties
    const current = specialtyMap.get(editing.specialtyId)
    if (current && !current.active) return [current, ...activeSpecialties]
    return activeSpecialties
  }, [activeSpecialties, editing, specialtyMap])

  // Load medical services list
  useEffect(() => {
    const controller = new AbortController()
    const seq = ++listSequence.current
    void medicalServiceGateway
      .list(query, controller.signal)
      .then((data) => {
        if (controller.signal.aborted || seq !== listSequence.current) return
        setResource({ key: requestKey, data })
      })
      .catch((error) => {
        if (controller.signal.aborted || seq !== listSequence.current) return
        setResource({ key: requestKey, error: medicalServiceMessage(error) })
      })
    return () => controller.abort()
  }, [query, requestKey])

  const triggerReloadList = useCallback(() => {
    setRevision((value) => value + 1)
  }, [])

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    setQuery((prev) => ({ ...prev, q: searchInput.trim(), page: 0 }))
  }

  const handleResetFilters = () => {
    setSearchInput('')
    setQuery({
      q: '',
      specialtyId: '',
      active: 'all',
      page: 0,
      size: PAGE_SIZE,
    })
  }

  const openCreate = () => {
    setEditing(null)
    setDraft(emptyDraft(activeSpecialties[0]?.id ?? ''))
    setFieldErrors({})
    setFormError('')
    setVersionConflict(false)
    setReloadedLatest(null)
    setBanner('')
    setEditorOpen(true)
  }

  const openEdit = (service: MedicalService) => {
    setEditing(service)
    setDraft(draftFromService(service))
    setFieldErrors({})
    setFormError('')
    setVersionConflict(false)
    setReloadedLatest(null)
    setBanner('')
    setEditorOpen(true)
  }

  const closeEditor = () => {
    if (submitting || reloadingConflict) return
    setEditorOpen(false)
    setEditing(null)
    setFormError('')
    setFieldErrors({})
    setVersionConflict(false)
    setReloadedLatest(null)
  }

  const formatMoneyFieldOnBlur = (field: 'priceVnd' | 'depositVnd') => {
    const parsed = parseVndInput(draft[field])
    if (parsed !== null) {
      setDraft((prev) => ({ ...prev, [field]: formatVndGrouped(parsed) }))
    }
  }

  const previewRemaining = useMemo(() => {
    const p = parseVndInput(draft.priceVnd)
    const d = parseVndInput(draft.depositVnd)
    if (p === null || d === null) return null
    return calculateRemainingVnd(p, d)
  }, [draft.priceVnd, draft.depositVnd])

  const handleReloadConflict = async () => {
    if (!editing || reloadingConflict) return
    setReloadingConflict(true)
    setFormError('')
    try {
      const latest = await medicalServiceGateway.get(editing.id)
      // Update baseline version without silently discarding the user's current form draft.
      setEditing(latest)
      setReloadedLatest(latest)
      setVersionConflict(false)
      triggerReloadList()
    } catch (error) {
      setFormError(medicalServiceMessage(error))
    } finally {
      setReloadingConflict(false)
    }
  }

  const handleApplyServerValues = () => {
    if (!reloadedLatest) return
    setDraft(draftFromService(reloadedLatest))
    setFieldErrors({})
    setFormError('')
    setReloadedLatest(null)
  }

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!canManage) return
    setFormError('')
    setVersionConflict(false)

    const errors = validateMedicalServiceDraft(draft)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    if (editing) {
      const patch = buildMedicalServicePatch(editing, draft)
      if (!patch) {
        setFormError('Không có thay đổi nào để cập nhật.')
        return
      }
      await runSubmit(async () => {
        try {
          await medicalServiceGateway.patch(editing.id, patch)
          setEditorOpen(false)
          setEditing(null)
          setReloadedLatest(null)
          setBanner(
            isMock
              ? 'DEMO · Đã cập nhật dịch vụ khám.'
              : 'Đã cập nhật dịch vụ khám.',
          )
          triggerReloadList()
        } catch (error) {
          if (error instanceof MedicalServiceError) {
            if (Object.keys(error.fields).length > 0) {
              setFieldErrors(error.fields)
            }
            if (error.code === 'VERSION_CONFLICT') {
              setVersionConflict(true)
            }
          }
          setFormError(medicalServiceMessage(error))
        }
      })
      return
    }

    await runSubmit(async () => {
      try {
        await medicalServiceGateway.create(draft)
        setEditorOpen(false)
        setBanner(
          isMock
            ? 'DEMO · Đã tạo dịch vụ khám mới.'
            : 'Đã tạo dịch vụ khám mới.',
        )
        setQuery((prev) => ({ ...prev, page: 0 }))
        triggerReloadList()
      } catch (error) {
        if (error instanceof MedicalServiceError) {
          if (Object.keys(error.fields).length > 0) {
            setFieldErrors(error.fields)
          }
        }
        setFormError(medicalServiceMessage(error))
      }
    })
  }

  const openToggleDialog = (service: MedicalService) => {
    setToggleTarget(service)
    setToggleError('')
    setToggleVersionConflict(false)
    setBanner('')
  }

  const closeToggleDialog = () => {
    if (submitting) return
    setToggleTarget(null)
    setToggleError('')
    setToggleVersionConflict(false)
  }

  const handleReloadToggleTarget = async () => {
    if (!toggleTarget) return
    setToggleError('')
    try {
      const latest = await medicalServiceGateway.get(toggleTarget.id)
      setToggleTarget(latest)
      setToggleVersionConflict(false)
      triggerReloadList()
    } catch (error) {
      setToggleError(medicalServiceMessage(error))
    }
  }

  const handleConfirmToggle = async () => {
    if (!toggleTarget || !canManage) return
    setToggleError('')
    setToggleVersionConflict(false)
    await runSubmit(async () => {
      try {
        await medicalServiceGateway.patch(toggleTarget.id, {
          isActive: !toggleTarget.isActive,
          expectedVersion: toggleTarget.version,
        })
        setToggleTarget(null)
        setBanner(
          isMock
            ? 'DEMO · Đã cập nhật trạng thái dịch vụ.'
            : 'Đã cập nhật trạng thái dịch vụ.',
        )
        triggerReloadList()
      } catch (error) {
        if (
          error instanceof MedicalServiceError &&
          error.code === 'VERSION_CONFLICT'
        ) {
          setToggleVersionConflict(true)
        }
        setToggleError(medicalServiceMessage(error))
      }
    })
  }

  const hasFilters =
    query.q.length > 0 || query.specialtyId.length > 0 || query.active !== 'all'

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              DANH MỤC CHUYÊN MÔN
            </span>
            {isMock && (
              <Badge variant="outline" className="text-xs">
                DEMO · MOCK
              </Badge>
            )}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Danh mục dịch vụ khám
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {canManage
              ? 'Quản lý dịch vụ khám, giá dịch vụ, tiền đặt cọc và thời lượng theo chuyên khoa.'
              : 'Tra cứu danh mục dịch vụ khám và bảng giá hiện hành (chế độ chỉ xem).'}
          </p>
        </div>
        {canManage && (
          <Button onClick={openCreate} className="h-10 gap-2">
            <Plus className="size-4" aria-hidden="true" />
            Thêm dịch vụ
          </Button>
        )}
      </div>

      {banner && (
        <Alert role="status">
          <AlertDescription>{banner}</AlertDescription>
        </Alert>
      )}

      {/* Search & Filters */}
      <Card className="p-4 sm:p-5">
        <form
          onSubmit={handleSearchSubmit}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12"
        >
          <div className="space-y-1.5 sm:col-span-2 lg:col-span-4">
            <Label htmlFor="service-search">Tìm theo mã hoặc tên dịch vụ</Label>
            <div className="flex gap-2">
              <Input
                id="service-search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="VD: GENERAL_CHECKUP, Khám tổng quát..."
              />
              <Button
                type="submit"
                variant="outline"
                className="h-10 shrink-0 gap-1.5"
              >
                <Search className="size-4" aria-hidden="true" />
                Tìm
              </Button>
            </div>
          </div>

          <div className="space-y-1.5 lg:col-span-3">
            <Label htmlFor="service-filter-specialty">Chuyên khoa</Label>
            <select
              id="service-filter-specialty"
              className={selectClass}
              value={query.specialtyId}
              onChange={(event) =>
                setQuery((prev) => ({
                  ...prev,
                  specialtyId: event.target.value,
                  page: 0,
                }))
              }
            >
              <option value="">Tất cả chuyên khoa</option>
              {specialties.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {!item.active ? ' (Ngừng hoạt động)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5 lg:col-span-3">
            <Label htmlFor="service-filter-status">Trạng thái</Label>
            <select
              id="service-filter-status"
              className={selectClass}
              value={query.active}
              onChange={(event) =>
                setQuery((prev) => ({
                  ...prev,
                  active: event.target.value as MedicalServiceQuery['active'],
                  page: 0,
                }))
              }
            >
              <option value="all">Tất cả trạng thái</option>
              <option value="active">Đang hoạt động</option>
              <option value="inactive">Ngừng hoạt động</option>
            </select>
          </div>

          <div className="flex items-end lg:col-span-2">
            <Button
              type="button"
              variant="ghost"
              className="h-10 w-full"
              disabled={!hasFilters && !searchInput}
              onClick={handleResetFilters}
            >
              Đặt lại bộ lọc
            </Button>
          </div>
        </form>
      </Card>

      {/* Content states */}
      {loading ? (
        <LoadingState demo={isMock} />
      ) : listError ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{listError}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={triggerReloadList}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Thử lại
            </Button>
          </AlertDescription>
        </Alert>
      ) : !pageData || pageData.items.length === 0 ? (
        <Card>
          <EmptyState
            title={
              hasFilters
                ? 'Không tìm thấy dịch vụ phù hợp'
                : 'Chưa có dịch vụ khám nào'
            }
            description={
              hasFilters
                ? 'Thử thay đổi từ khóa tìm kiếm hoặc đặt lại bộ lọc.'
                : canManage
                  ? 'Bắt đầu bằng cách thêm dịch vụ khám đầu tiên cho phòng khám.'
                  : 'Danh mục dịch vụ khám hiện chưa có dữ liệu.'
            }
            showAction={false}
          />
          {hasFilters && (
            <div className="flex justify-center pb-8">
              <Button variant="outline" onClick={handleResetFilters}>
                Đặt lại bộ lọc
              </Button>
            </div>
          )}
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <span>
              Hiển thị{' '}
              <strong className="font-medium text-foreground tabular-nums">
                {pageData.items.length}
              </strong>{' '}
              / {pageData.totalElements} dịch vụ khám
            </span>
          </div>

          <ul role="list" className="grid grid-cols-1 gap-4">
            {pageData.items.map((service) => {
              const remaining =
                calculateRemainingVnd(service.priceVnd, service.depositVnd) ??
                '0'
              const specialtyName =
                specialtyMap.get(service.specialtyId)?.name ??
                `Chuyên khoa #${service.specialtyId}`
              return (
                <li key={service.id}>
                  <Card className="p-4 sm:p-5">
                    <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                      <div className="min-w-0 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant="outline"
                            className="font-mono text-xs"
                          >
                            {service.code}
                          </Badge>
                          <Badge
                            variant={service.isActive ? 'default' : 'secondary'}
                          >
                            {service.isActive
                              ? 'Đang hoạt động'
                              : 'Ngừng hoạt động'}
                          </Badge>
                          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                            <Clock className="size-3.5" aria-hidden="true" />
                            {service.slotMinutes} phút
                          </span>
                        </div>
                        <h2 className="truncate text-base font-semibold sm:text-lg">
                          {service.name}
                        </h2>
                        <p className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                          <Tag
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span>{specialtyName}</span>
                        </p>
                      </div>

                      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between lg:justify-end">
                        <dl className="grid grid-cols-3 gap-3 rounded-lg border bg-muted/30 px-3 py-2 text-xs sm:gap-5 sm:px-4">
                          <div>
                            <dt className="text-muted-foreground">
                              Giá dịch vụ
                            </dt>
                            <dd className="mt-0.5 font-semibold text-foreground tabular-nums">
                              {formatVndCurrency(service.priceVnd)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">Đặt cọc</dt>
                            <dd className="mt-0.5 font-semibold text-foreground tabular-nums">
                              {formatVndCurrency(service.depositVnd)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">Còn lại</dt>
                            <dd className="mt-0.5 font-semibold text-foreground tabular-nums">
                              {formatVndCurrency(remaining)}
                            </dd>
                          </div>
                        </dl>

                        {canManage && (
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-9 gap-1.5"
                              onClick={() => openEdit(service)}
                            >
                              <Pencil className="size-3.5" aria-hidden="true" />
                              Chỉnh sửa
                            </Button>
                            <Button
                              type="button"
                              variant={service.isActive ? 'outline' : 'default'}
                              size="sm"
                              className="h-9 gap-1.5"
                              onClick={() => openToggleDialog(service)}
                            >
                              <Power className="size-3.5" aria-hidden="true" />
                              {service.isActive
                                ? 'Tắt hoạt động'
                                : 'Kích hoạt lại'}
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  </Card>
                </li>
              )
            })}
          </ul>

          {/* Pagination */}
          {pageData.totalPages > 1 && (
            <nav
              aria-label="Phân trang dịch vụ khám"
              className="flex flex-wrap items-center justify-between gap-3 pt-2"
            >
              <span className="text-sm text-muted-foreground tabular-nums">
                Trang {pageData.page + 1} / {pageData.totalPages}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pageData.page <= 0}
                  onClick={() =>
                    setQuery((prev) => ({
                      ...prev,
                      page: Math.max(0, prev.page - 1),
                    }))
                  }
                >
                  Trang trước
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pageData.page + 1 >= pageData.totalPages}
                  onClick={() =>
                    setQuery((prev) => ({ ...prev, page: prev.page + 1 }))
                  }
                >
                  Trang sau
                </Button>
              </div>
            </nav>
          )}
        </div>
      )}

      {/* Create / Edit Dialog */}
      <Dialog
        open={editorOpen}
        onOpenChange={(open) => {
          if (!open) closeEditor()
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <div className="space-y-1.5">
            <DialogTitle>
              {editing ? 'Chỉnh sửa dịch vụ khám' : 'Thêm dịch vụ khám'}
            </DialogTitle>
            <DialogDescription>
              {editing
                ? 'Cập nhật thông tin dịch vụ, giá và tiền đặt cọc (đơn vị VND nguyên).'
                : 'Nhập thông tin dịch vụ khám mới. Giá và tiền đặt cọc có thể bằng 0.'}
            </DialogDescription>
          </div>

          <form onSubmit={handleSave} noValidate className="space-y-4">
            {formError && (
              <Alert variant="destructive" role="alert">
                <AlertDescription className="space-y-2">
                  <p>{formError}</p>
                  {versionConflict && editing && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={reloadingConflict}
                        onClick={handleReloadConflict}
                        className="gap-1.5"
                      >
                        <RefreshCw className="size-3.5" aria-hidden="true" />
                        {reloadingConflict
                          ? 'Đang tải bản mới nhất...'
                          : 'Tải lại bản mới nhất'}
                      </Button>
                    </div>
                  )}
                </AlertDescription>
              </Alert>
            )}

            {reloadedLatest && (
              <Alert role="status">
                <AlertDescription className="space-y-2 text-xs sm:text-sm">
                  <p className="font-medium">
                    Đã tải bản mới nhất từ máy chủ (phiên bản{' '}
                    {reloadedLatest.version}). Bản nháp hiện tại của bạn vẫn
                    được giữ nguyên.
                  </p>
                  <p className="text-muted-foreground tabular-nums">
                    Máy chủ hiện tại: {reloadedLatest.name} · Giá{' '}
                    {formatVndCurrency(reloadedLatest.priceVnd)} · Cọc{' '}
                    {formatVndCurrency(reloadedLatest.depositVnd)} ·{' '}
                    {reloadedLatest.slotMinutes} phút
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleApplyServerValues}
                  >
                    Áp dụng dữ liệu máy chủ vào biểu mẫu
                  </Button>
                </AlertDescription>
              </Alert>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="service-field-code">Mã dịch vụ</Label>
                <Input
                  id="service-field-code"
                  value={draft.code}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      code: normalizeServiceCode(event.target.value),
                    }))
                  }
                  placeholder="GENERAL_CHECKUP"
                  aria-invalid={Boolean(fieldErrors.code)}
                  aria-describedby={
                    fieldErrors.code ? 'service-error-code' : undefined
                  }
                />
                {fieldErrors.code && (
                  <p
                    id="service-error-code"
                    className="text-xs text-destructive"
                  >
                    {fieldErrors.code}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="service-field-slotMinutes">
                  Thời lượng khám
                </Label>
                <select
                  id="service-field-slotMinutes"
                  className={selectClass}
                  value={draft.slotMinutes}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      slotMinutes: Number(event.target.value),
                    }))
                  }
                  aria-invalid={Boolean(fieldErrors.slotMinutes)}
                  aria-describedby={
                    fieldErrors.slotMinutes
                      ? 'service-error-slotMinutes'
                      : undefined
                  }
                >
                  {ALLOWED_SLOT_MINUTES.map((mins) => (
                    <option key={mins} value={mins}>
                      {mins} phút
                    </option>
                  ))}
                </select>
                {fieldErrors.slotMinutes && (
                  <p
                    id="service-error-slotMinutes"
                    className="text-xs text-destructive"
                  >
                    {fieldErrors.slotMinutes}
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="service-field-name">Tên dịch vụ</Label>
              <Input
                id="service-field-name"
                value={draft.name}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, name: event.target.value }))
                }
                placeholder="Khám tổng quát"
                maxLength={120}
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={
                  fieldErrors.name ? 'service-error-name' : undefined
                }
              />
              {fieldErrors.name && (
                <p id="service-error-name" className="text-xs text-destructive">
                  {fieldErrors.name}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="service-field-specialtyId">Chuyên khoa</Label>
              <select
                id="service-field-specialtyId"
                className={selectClass}
                value={draft.specialtyId}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    specialtyId: event.target.value,
                  }))
                }
                aria-invalid={Boolean(fieldErrors.specialtyId)}
                aria-describedby={
                  fieldErrors.specialtyId
                    ? 'service-error-specialtyId'
                    : undefined
                }
              >
                <option value="">Chọn chuyên khoa</option>
                {formSpecialties.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {!item.active ? ' (Ngừng hoạt động)' : ''}
                  </option>
                ))}
              </select>
              {fieldErrors.specialtyId && (
                <p
                  id="service-error-specialtyId"
                  className="text-xs text-destructive"
                >
                  {fieldErrors.specialtyId}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="service-field-priceVnd">
                  Giá dịch vụ (VND)
                </Label>
                <Input
                  id="service-field-priceVnd"
                  inputMode="numeric"
                  className="tabular-nums"
                  value={draft.priceVnd}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      priceVnd: event.target.value,
                    }))
                  }
                  onBlur={() => formatMoneyFieldOnBlur('priceVnd')}
                  placeholder="300.000"
                  aria-invalid={Boolean(fieldErrors.priceVnd)}
                  aria-describedby={
                    fieldErrors.priceVnd ? 'service-error-priceVnd' : undefined
                  }
                />
                {fieldErrors.priceVnd && (
                  <p
                    id="service-error-priceVnd"
                    className="text-xs text-destructive"
                  >
                    {fieldErrors.priceVnd}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="service-field-depositVnd">
                  Tiền đặt cọc (VND)
                </Label>
                <Input
                  id="service-field-depositVnd"
                  inputMode="numeric"
                  className="tabular-nums"
                  value={draft.depositVnd}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      depositVnd: event.target.value,
                    }))
                  }
                  onBlur={() => formatMoneyFieldOnBlur('depositVnd')}
                  placeholder="50.000"
                  aria-invalid={Boolean(fieldErrors.depositVnd)}
                  aria-describedby={
                    fieldErrors.depositVnd
                      ? 'service-error-depositVnd'
                      : undefined
                  }
                />
                {fieldErrors.depositVnd && (
                  <p
                    id="service-error-depositVnd"
                    className="text-xs text-destructive"
                  >
                    {fieldErrors.depositVnd}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border bg-muted/40 px-3 py-2 text-sm">
              <span className="text-muted-foreground">
                Số tiền còn lại (thanh toán tại phòng khám)
              </span>
              <strong className="font-semibold tabular-nums">
                {previewRemaining !== null
                  ? formatVndCurrency(previewRemaining)
                  : '—'}
              </strong>
            </div>

            <label className="flex cursor-pointer items-center gap-2.5 text-sm">
              <input
                id="service-field-isActive"
                type="checkbox"
                className="size-4 rounded border-input accent-primary"
                checked={draft.isActive}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    isActive: event.target.checked,
                  }))
                }
              />
              <span>Đang hoạt động (cho phép áp dụng)</span>
            </label>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={submitting || reloadingConflict}
                onClick={closeEditor}
              >
                Hủy
              </Button>
              <Button type="submit" disabled={submitting || reloadingConflict}>
                {submitting
                  ? 'Đang lưu...'
                  : editing
                    ? 'Lưu thay đổi'
                    : 'Tạo dịch vụ'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Active / Inactive Confirm Dialog */}
      <Dialog
        open={Boolean(toggleTarget)}
        onOpenChange={(open) => {
          if (!open) closeToggleDialog()
        }}
      >
        <DialogContent role="alertdialog" className="sm:max-w-md">
          <div className="space-y-1.5">
            <DialogTitle>
              {toggleTarget?.isActive
                ? 'Tắt hoạt động dịch vụ khám?'
                : 'Kích hoạt lại dịch vụ khám?'}
            </DialogTitle>
            <DialogDescription>
              {toggleTarget?.isActive
                ? `Dịch vụ "${toggleTarget.name}" (${toggleTarget.code}) sẽ ngừng hiển thị cho các lượt đặt mới.`
                : `Dịch vụ "${toggleTarget?.name}" (${toggleTarget?.code}) sẽ hoạt động trở lại.`}
            </DialogDescription>
          </div>

          {toggleError && (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="space-y-2">
                <p>{toggleError}</p>
                {toggleVersionConflict && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleReloadToggleTarget}
                  >
                    Tải lại trạng thái mới nhất
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={closeToggleDialog}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant={toggleTarget?.isActive ? 'destructive' : 'default'}
              disabled={submitting}
              onClick={handleConfirmToggle}
            >
              {submitting ? 'Đang xử lý...' : 'Xác nhận'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
