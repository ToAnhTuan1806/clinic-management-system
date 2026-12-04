import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Calendar,
  ChevronLeft,
  Clock,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Stethoscope,
  Tag,
  UserRound,
} from 'lucide-react'
import { useAuth } from '@/auth/context'
import { useSubmission } from '@/auth/use-submission'
import { EmptyState, LoadingState } from '@/components/page-states'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { checkoutGateway, isCheckoutEnabled } from '@/checkout/gateway'
import { isPaymentEnabled } from '@/payment/gateway'
import {
  canSubmitDepositCheckout,
  recordPendingPriceAck,
} from '@/payment/model'
import {
  CheckoutError,
  checkoutErrorMessage,
  checkoutIntentSignature,
  checkoutRemainingVnd,
  formatVndCurrency,
  generateCheckoutRequestKey,
  hasDeposit,
  slotDurationMinutes,
  validateCheckoutInput,
} from '@/checkout/model'
import { directoryGateway } from '@/directory/gateway'
import type { Doctor, Specialty } from '@/directory/model'
import { patientGateway } from '@/patient/gateway'
import type { Patient } from '@/patient/model'
import { scheduleGateway } from '@/schedule/gateway'
import {
  formatVnDateFull,
  formatVnTimeRange,
  getVnTodayString,
  type ScheduleSlot,
} from '@/schedule/model'
import { medicalServiceGateway } from '@/service-catalog/gateway'
import {
  MedicalServiceError,
  medicalServiceMessage,
  type MedicalService,
} from '@/service-catalog/model'

type WizardStep = 1 | 2 | 3 | 4

interface PriceChangePrompt {
  oldPriceVnd: string
  oldDepositVnd: string
  oldSlotMinutes: number
  reloading: boolean
  reloadError: string
  updatedService: MedicalService | null
  serviceInactive: boolean
  reconfirmed: boolean
}

const STEPS: { step: WizardStep; label: string }[] = [
  { step: 1, label: 'Dịch vụ khám' },
  { step: 2, label: 'Bác sĩ' },
  { step: 3, label: 'Ngày & Giờ' },
  { step: 4, label: 'Xác nhận' },
]

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

export function ServiceBookingWizard() {
  const { version } = useAuth()
  return <ServiceBookingWorkspace key={version} />
}

function ServiceBookingWorkspace() {
  const { user, version: sessionVersion } = useAuth()
  const navigate = useNavigate()
  const role = user?.role ?? 'PATIENT'
  const isReceptionist = role === 'RECEPTIONIST'
  const isMock = checkoutGateway.mode === 'mock'

  const [step, setStep] = useState<WizardStep>(1)

  // Step 1: Active Medical Services & Specialty filter
  const [searchInput, setSearchInput] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [specialtyFilter, setSpecialtyFilter] = useState('')
  const [serviceRevision, setServiceRevision] = useState(0)
  const [specialties, setSpecialties] = useState<Specialty[]>([])
  const [servicesRes, setServicesRes] = useState<{
    key: string
    items?: MedicalService[]
    error?: string
  } | null>(null)
  const [selectedService, setSelectedService] = useState<MedicalService | null>(
    null,
  )

  // Step 2: Active Doctors matching selectedService.specialtyId
  const [doctorRevision, setDoctorRevision] = useState(0)
  const [doctorsRes, setDoctorsRes] = useState<{
    key: string
    items?: Doctor[]
    error?: string
  } | null>(null)
  const [selectedDoctor, setSelectedDoctor] = useState<Doctor | null>(null)

  // Step 3: Date (VN timezone) & Slots matching selectedService.slotMinutes
  const todayStr = useMemo(() => getVnTodayString(), [])
  const [selectedDate, setSelectedDate] = useState(todayStr)
  const [slotRevision, setSlotRevision] = useState(0)
  const [slotsRes, setSlotsRes] = useState<{
    key: string
    items?: ScheduleSlot[]
    fetchedAtMs?: number
    error?: string
  } | null>(null)
  const [selectedSlot, setSelectedSlot] = useState<ScheduleSlot | null>(null)

  // Step 4: Reason, Receptionist Patient Selection, Idempotent RequestKey
  const [reason, setReason] = useState('')
  const [patientSearch, setPatientSearch] = useState('')
  const [patientId, setPatientId] = useState('')
  const [patients, setPatients] = useState<Patient[]>([])
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState('')
  const [priceChange, setPriceChange] = useState<PriceChangePrompt | null>(null)
  const priceReloadRef = useRef<AbortController | null>(null)
  const { pending: submitting, run: runSubmit } = useSubmission()

  // Stable requestKey per checkout intent (reused on retry/timeout, regenerated only on new intent)
  const intentKeyRef = useRef<{ signature: string; key: string }>({
    signature: '',
    key: generateCheckoutRequestKey(),
  })

  useEffect(() => {
    return () => priceReloadRef.current?.abort()
  }, [])

  // Load active specialties for filter & display
  useEffect(() => {
    const controller = new AbortController()
    void directoryGateway
      .specialtyOptions(controller.signal, true)
      .then((list) => {
        if (!controller.signal.aborted) setSpecialties(list)
      })
      .catch(() => {
        if (!controller.signal.aborted) setSpecialties([])
      })
    return () => controller.abort()
  }, [])

  const specialtyMap = useMemo(
    () => new Map(specialties.map((s) => [s.id, s])),
    [specialties],
  )

  // Step 1: Load active services
  const servicesKey = `${appliedSearch}|${specialtyFilter}|${serviceRevision}`
  const servicesCurrent = servicesRes?.key === servicesKey ? servicesRes : null
  const loadingServices = servicesCurrent === null

  useEffect(() => {
    const controller = new AbortController()
    void medicalServiceGateway
      .list(
        {
          q: appliedSearch,
          specialtyId: specialtyFilter,
          active: 'active',
          page: 0,
          size: 100,
        },
        controller.signal,
      )
      .then((page) => {
        if (!controller.signal.aborted) {
          setServicesRes({
            key: servicesKey,
            items: page.items.filter((item) => item.isActive),
          })
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setServicesRes({
            key: servicesKey,
            error: medicalServiceMessage(error),
          })
        }
      })
    return () => controller.abort()
  }, [appliedSearch, specialtyFilter, servicesKey])

  // Step 2: Load active doctors matching service specialty
  const doctorsKey = selectedService
    ? `${selectedService.specialtyId}|${doctorRevision}`
    : ''
  const doctorsCurrent = doctorsRes?.key === doctorsKey ? doctorsRes : null
  const loadingDoctors = Boolean(selectedService) && doctorsCurrent === null

  useEffect(() => {
    if (!selectedService) return
    const controller = new AbortController()
    void directoryGateway
      .listDoctors(
        {
          search: '',
          page: 0,
          pageSize: 100,
          active: 'active',
          specialtyId: selectedService.specialtyId,
        },
        controller.signal,
      )
      .then((page) => {
        if (!controller.signal.aborted) {
          setDoctorsRes({
            key: doctorsKey,
            items: page.items.filter(
              (doc) =>
                doc.active && doc.specialtyId === selectedService.specialtyId,
            ),
          })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setDoctorsRes({
            key: doctorsKey,
            error:
              'Không thể tải danh sách bác sĩ theo chuyên khoa. Vui lòng thử lại.',
          })
        }
      })
    return () => controller.abort()
  }, [selectedService, doctorsKey])

  // Step 3: Load available slots for selected doctor & date
  const slotsKey =
    selectedDoctor && selectedDate
      ? `${selectedDoctor.id}|${selectedDate}|${slotRevision}`
      : ''
  const slotsCurrent = slotsRes?.key === slotsKey ? slotsRes : null
  const loadingSlots = Boolean(selectedDoctor) && slotsCurrent === null

  useEffect(() => {
    if (!selectedDoctor || !selectedDate) return
    const controller = new AbortController()
    void scheduleGateway
      .listDoctorSlots(selectedDoctor.id, selectedDate, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setSlotsRes({ key: slotsKey, items, fetchedAtMs: Date.now() })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setSlotsRes({
            key: slotsKey,
            error: 'Không thể tải khung giờ khám khả dụng. Vui lòng thử lại.',
          })
        }
      })
    return () => controller.abort()
  }, [selectedDoctor, selectedDate, slotsKey])

  // Step 4: Load active patients for RECEPTIONIST
  useEffect(() => {
    if (!isReceptionist || step !== 4) return
    const controller = new AbortController()
    void patientGateway
      .listPatients(
        {
          search: patientSearch.trim(),
          page: 0,
          pageSize: 20,
          active: 'active',
        },
        controller.signal,
      )
      .then((page) => {
        if (!controller.signal.aborted) {
          setPatients(page.items.filter((p) => p.active))
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setPatients([])
      })
    return () => controller.abort()
  }, [isReceptionist, step, patientSearch])

  const matchingSlots = useMemo(() => {
    const raw = slotsCurrent?.items ?? []
    const nowMs = slotsCurrent?.fetchedAtMs ?? 0
    if (!selectedService) return []
    return raw.filter((slot) => {
      if (slot.status !== 'AVAILABLE') return false
      if (Date.parse(slot.startsAt) <= nowMs) return false
      return (
        slotDurationMinutes(slot.startsAt, slot.endsAt) ===
        selectedService.slotMinutes
      )
    })
  }, [slotsCurrent, selectedService])

  const totalAvailableBeforeDurationFilter = useMemo(() => {
    const raw = slotsCurrent?.items ?? []
    const nowMs = slotsCurrent?.fetchedAtMs ?? 0
    return raw.filter(
      (slot) =>
        slot.status === 'AVAILABLE' && Date.parse(slot.startsAt) > nowMs,
    ).length
  }, [slotsCurrent])

  // Selecting a service resets doctor & slot cleanly (FE-CO07)
  const handleSelectService = (service: MedicalService) => {
    priceReloadRef.current?.abort()
    setPriceChange(null)
    if (selectedService?.id !== service.id) {
      setSelectedService(service)
      setSelectedDoctor(null)
      setSelectedSlot(null)
      setSubmitError('')
      setFieldErrors({})
    }
    setStep(2)
  }

  // Selecting a doctor resets slot cleanly (FE-CO07)
  const handleSelectDoctor = (doctor: Doctor) => {
    priceReloadRef.current?.abort()
    setPriceChange(null)
    if (selectedDoctor?.id !== doctor.id) {
      setSelectedDoctor(doctor)
      setSelectedSlot(null)
      setSubmitError('')
      setFieldErrors({})
    }
    setStep(3)
  }

  // Changing date resets slot cleanly (FE-CO07)
  const handleChangeDate = (nextDate: string) => {
    priceReloadRef.current?.abort()
    setPriceChange(null)
    setSelectedDate(nextDate)
    setSelectedSlot(null)
    setSubmitError('')
  }

  const handleSelectSlot = (slot: ScheduleSlot) => {
    priceReloadRef.current?.abort()
    setPriceChange(null)
    setSelectedSlot(slot)
    setSubmitError('')
    setFieldErrors({})
    setStep(4)
  }

  const reloadAuthoritativeService = (service: MedicalService) => {
    priceReloadRef.current?.abort()
    const controller = new AbortController()
    priceReloadRef.current = controller
    setPriceChange({
      oldPriceVnd: service.priceVnd,
      oldDepositVnd: service.depositVnd,
      oldSlotMinutes: service.slotMinutes,
      reloading: true,
      reloadError: '',
      updatedService: null,
      serviceInactive: false,
      reconfirmed: false,
    })
    void medicalServiceGateway
      .get(service.id, controller.signal)
      .then((fresh) => {
        if (controller.signal.aborted) return
        if (!fresh.isActive) {
          setPriceChange((prev) =>
            prev
              ? {
                  ...prev,
                  reloading: false,
                  serviceInactive: true,
                  updatedService: null,
                }
              : null,
          )
          return
        }
        setPriceChange((prev) =>
          prev
            ? {
                ...prev,
                reloading: false,
                reloadError: '',
                updatedService: fresh,
              }
            : null,
        )
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        if (err instanceof MedicalServiceError && err.status === 404) {
          setPriceChange((prev) =>
            prev
              ? {
                  ...prev,
                  reloading: false,
                  serviceInactive: true,
                  updatedService: null,
                }
              : null,
          )
          return
        }
        setPriceChange((prev) =>
          prev
            ? {
                ...prev,
                reloading: false,
                reloadError: medicalServiceMessage(err),
              }
            : null,
        )
      })
  }

  const resolveRequestKey = (signature: string, forceNew = false) => {
    if (forceNew || intentKeyRef.current.signature !== signature) {
      intentKeyRef.current = {
        signature,
        key: generateCheckoutRequestKey(),
      }
    }
    return intentKeyRef.current.key
  }

  const submitCheckoutForService = async (
    targetService: MedicalService,
    forceNewIntent = false,
  ) => {
    if (!selectedSlot) return
    if (
      !canSubmitDepositCheckout(
        isCheckoutEnabled,
        isPaymentEnabled,
        targetService.depositVnd,
      )
    ) {
      setSubmitError(
        'Thanh toán đặt cọc trực tuyến chưa được kích hoạt. Hiện chỉ hỗ trợ đặt dịch vụ không yêu cầu đặt cọc hoặc vui lòng liên hệ lễ tân.',
      )
      return
    }
    setSubmitError('')

    const signature = checkoutIntentSignature({
      medicalServiceId: targetService.id,
      scheduleId: selectedSlot.scheduleId,
      startAt: selectedSlot.startsAt,
      expectedPriceVnd: targetService.priceVnd,
      expectedDepositVnd: targetService.depositVnd,
      patientId: isReceptionist ? patientId : undefined,
      reason,
    })
    const requestKey = resolveRequestKey(signature, forceNewIntent)
    const input = {
      medicalServiceId: targetService.id,
      scheduleId: selectedSlot.scheduleId,
      startAt: selectedSlot.startsAt,
      requestKey,
      expectedPriceVnd: targetService.priceVnd,
      expectedDepositVnd: targetService.depositVnd,
      reason: reason.trim() || undefined,
      ...(isReceptionist ? { patientId: patientId.trim() } : {}),
    }

    const errors = validateCheckoutInput(input, role)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    await runSubmit(async () => {
      try {
        const result = await checkoutGateway.create(input)
        // Defense-in-depth: track any unexpected snapshot variance in JS memory (never browser storage).
        recordPendingPriceAck(sessionVersion, result.snapshot.appointmentId, {
          displayedPriceVnd: targetService.priceVnd,
          displayedDepositVnd: targetService.depositVnd,
          snapshotPriceVnd: result.snapshot.priceVnd,
          snapshotDepositVnd: result.snapshot.depositVnd,
        })
        // Store snapshot in router memory state only (never localStorage/sessionStorage).
        void navigate(`/booking/checkout/${result.snapshot.appointmentId}`, {
          state: {
            snapshot: result.snapshot,
            replayed: result.replayed,
            displayedPriceVnd: targetService.priceVnd,
            displayedDepositVnd: targetService.depositVnd,
          },
        })
      } catch (error) {
        if (error instanceof CheckoutError) {
          if (error.code === 'CHECKOUT_PRICE_CHANGED') {
            // PAY-FINAL-01: stop mutation, never auto-retry, reload authoritative service & require explicit reconfirmation.
            setSubmitError('')
            reloadAuthoritativeService(targetService)
            return
          }
          if (
            error.code === 'SLOT_ALREADY_BOOKED' ||
            error.code === 'SLOT_UNAVAILABLE'
          ) {
            setSubmitError(checkoutErrorMessage(error))
            setSelectedSlot(null)
            setSlotRevision((v) => v + 1)
            setStep(3)
            return
          }
          if (error.code === 'IDEMPOTENCY_CONFLICT') {
            intentKeyRef.current = {
              signature: '',
              key: generateCheckoutRequestKey(),
            }
          }
          if (error.status === 0 || error.status >= 500) {
            // Preserve requestKey + expected quote on unknown outcome so explicit retry verifies safely.
            setSubmitError(
              'Không rõ kết quả từ máy chủ do lỗi mạng hoặc quá thời gian chờ. Chưa xác nhận tạo lịch — bấm gửi lại để kiểm tra an toàn bằng cùng mã yêu cầu mà không tạo trùng lịch.',
            )
            return
          }
        }
        setSubmitError(checkoutErrorMessage(error))
      }
    })
  }

  const handleSubmitCheckout = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!selectedService || !selectedSlot || priceChange) return
    await submitCheckoutForService(selectedService, false)
  }

  const handleConfirmUpdatedPrice = async () => {
    if (!priceChange?.updatedService || !priceChange.reconfirmed) return
    const fresh = priceChange.updatedService
    setSelectedService(fresh)
    setPriceChange(null)
    setServiceRevision((v) => v + 1)
    await submitCheckoutForService(fresh, true)
  }

  const handleDeclinePriceChange = () => {
    priceReloadRef.current?.abort()
    setPriceChange(null)
    setSelectedService(null)
    setSelectedDoctor(null)
    setSelectedSlot(null)
    setSubmitError('')
    setFieldErrors({})
    setServiceRevision((v) => v + 1)
    setStep(1)
  }

  const handleReselectSlotForUpdatedDuration = () => {
    if (!priceChange?.updatedService) return
    const fresh = priceChange.updatedService
    setSelectedService(fresh)
    setPriceChange(null)
    setSelectedSlot(null)
    setSlotRevision((v) => v + 1)
    setSubmitError('')
    setStep(3)
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              ĐẶT LỊCH THEO DỊCH VỤ KHÁM
            </span>
            {isMock && (
              <Badge variant="outline" className="text-xs">
                DEMO · CHECKOUT MOCK
              </Badge>
            )}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Đặt lịch khám
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Chọn dịch vụ khám, bác sĩ và khung giờ phù hợp. Chi phí và tiền đặt
            cọc được xác nhận từ máy chủ.
          </p>
        </div>
      </div>

      {/* Step Indicator */}
      <nav aria-label="Các bước đặt lịch khám">
        <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {STEPS.map((item) => {
            const isCurrent = step === item.step
            const isCompleted = step > item.step
            const canJump =
              item.step === 1 ||
              (item.step === 2 && Boolean(selectedService)) ||
              (item.step === 3 && Boolean(selectedService && selectedDoctor)) ||
              (item.step === 4 &&
                Boolean(selectedService && selectedDoctor && selectedSlot))
            return (
              <li key={item.step}>
                <button
                  type="button"
                  disabled={!canJump}
                  onClick={() => {
                    if (!canJump) return
                    if (item.step !== 4) {
                      priceReloadRef.current?.abort()
                      setPriceChange(null)
                    }
                    setStep(item.step)
                  }}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-xs transition sm:text-sm ${
                    isCurrent
                      ? 'border-primary bg-primary/5 font-semibold text-foreground'
                      : isCompleted
                        ? 'border-border bg-card text-foreground hover:bg-muted/40'
                        : 'border-border/60 bg-muted/20 text-muted-foreground disabled:cursor-not-allowed'
                  }`}
                >
                  <span
                    className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                      isCurrent
                        ? 'bg-primary text-primary-foreground'
                        : isCompleted
                          ? 'bg-emerald-600 text-white'
                          : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {item.step}
                  </span>
                  <span className="truncate">{item.label}</span>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>

      {submitError && step !== 4 && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>{submitError}</AlertDescription>
        </Alert>
      )}

      {/* STEP 1: SELECT MEDICAL SERVICE */}
      {step === 1 && (
        <div className="space-y-4">
          <Card className="p-4">
            <form
              onSubmit={(event) => {
                event.preventDefault()
                setAppliedSearch(searchInput.trim())
              }}
              className="grid grid-cols-1 gap-3 sm:grid-cols-12"
            >
              <div className="space-y-1.5 sm:col-span-6">
                <Label htmlFor="checkout-service-search">
                  Tìm dịch vụ khám
                </Label>
                <div className="flex gap-2">
                  <Input
                    id="checkout-service-search"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    placeholder="Nhập mã hoặc tên dịch vụ..."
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
              <div className="space-y-1.5 sm:col-span-4">
                <Label htmlFor="checkout-service-specialty">Chuyên khoa</Label>
                <select
                  id="checkout-service-specialty"
                  className={selectClass}
                  value={specialtyFilter}
                  onChange={(event) => setSpecialtyFilter(event.target.value)}
                >
                  <option value="">Tất cả chuyên khoa</option>
                  {specialties.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end sm:col-span-2">
                <Button
                  type="button"
                  variant="ghost"
                  className="h-10 w-full"
                  disabled={!appliedSearch && !specialtyFilter && !searchInput}
                  onClick={() => {
                    setSearchInput('')
                    setAppliedSearch('')
                    setSpecialtyFilter('')
                  }}
                >
                  Đặt lại
                </Button>
              </div>
            </form>
          </Card>

          {loadingServices ? (
            <LoadingState demo={isMock} />
          ) : servicesCurrent?.error ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>{servicesCurrent.error}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setServiceRevision((v) => v + 1)}
                  className="gap-1.5"
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  Thử lại
                </Button>
              </AlertDescription>
            </Alert>
          ) : !servicesCurrent?.items?.length ? (
            <Card>
              <EmptyState
                title="Không có dịch vụ khám phù hợp"
                description="Thử thay đổi từ khóa hoặc chọn chuyên khoa khác."
                showAction={false}
              />
            </Card>
          ) : (
            <ul role="list" className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {servicesCurrent.items.map((service) => {
                const remaining = checkoutRemainingVnd(service)
                const specName =
                  specialtyMap.get(service.specialtyId)?.name ??
                  `Chuyên khoa #${service.specialtyId}`
                const chosen = selectedService?.id === service.id
                return (
                  <li key={service.id}>
                    <Card
                      className={`flex h-full flex-col justify-between gap-4 p-4 sm:p-5 ${
                        chosen ? 'border-primary ring-1 ring-primary' : ''
                      }`}
                    >
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant="outline"
                            className="font-mono text-xs"
                          >
                            {service.code}
                          </Badge>
                          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                            <Clock className="size-3.5" aria-hidden="true" />
                            {service.slotMinutes} phút
                          </span>
                          {!hasDeposit(service.depositVnd) && (
                            <Badge variant="secondary" className="text-xs">
                              Không cần cọc
                            </Badge>
                          )}
                        </div>
                        <h2 className="text-base font-semibold sm:text-lg">
                          {service.name}
                        </h2>
                        <p className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                          <Tag className="size-3.5" aria-hidden="true" />
                          <span>{specName}</span>
                        </p>
                        <dl className="grid grid-cols-3 gap-2 rounded-lg border bg-muted/30 p-2.5 text-xs">
                          <div>
                            <dt className="text-muted-foreground">Giá khám</dt>
                            <dd className="mt-0.5 font-semibold tabular-nums">
                              {formatVndCurrency(service.priceVnd)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">Đặt cọc</dt>
                            <dd className="mt-0.5 font-semibold tabular-nums">
                              {formatVndCurrency(service.depositVnd)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">Còn lại</dt>
                            <dd className="mt-0.5 font-semibold tabular-nums">
                              {formatVndCurrency(remaining)}
                            </dd>
                          </div>
                        </dl>
                      </div>
                      <Button
                        type="button"
                        className="h-10 w-full gap-2"
                        onClick={() => handleSelectService(service)}
                      >
                        <span>Chọn dịch vụ này</span>
                        <ArrowRight className="size-4" aria-hidden="true" />
                      </Button>
                    </Card>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      {/* STEP 2: SELECT DOCTOR MATCHING SERVICE SPECIALTY */}
      {step === 2 && selectedService && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm text-muted-foreground">
              Dịch vụ đã chọn:{' '}
              <strong className="font-semibold text-foreground">
                {selectedService.name}
              </strong>{' '}
              ({selectedService.slotMinutes} phút)
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => setStep(1)}
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              Đổi dịch vụ
            </Button>
          </div>

          {loadingDoctors ? (
            <LoadingState demo={isMock} />
          ) : doctorsCurrent?.error ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>{doctorsCurrent.error}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setDoctorRevision((v) => v + 1)}
                >
                  Thử lại
                </Button>
              </AlertDescription>
            </Alert>
          ) : !doctorsCurrent?.items?.length ? (
            <Card>
              <EmptyState
                title="Chưa có bác sĩ đang hoạt động cho chuyên khoa này"
                description="Vui lòng chọn dịch vụ khám thuộc chuyên khoa khác."
                showAction={false}
              />
            </Card>
          ) : (
            <ul role="list" className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {doctorsCurrent.items.map((doctor) => (
                <li key={doctor.id}>
                  <Card className="flex h-full flex-col justify-between gap-4 p-4 sm:p-5">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <Stethoscope
                          className="size-4 text-primary"
                          aria-hidden="true"
                        />
                        <Badge variant="outline" className="font-mono text-xs">
                          {doctor.doctorCode}
                        </Badge>
                      </div>
                      <h2 className="text-base font-semibold">
                        {doctor.fullName}
                      </h2>
                      <p className="text-sm text-muted-foreground">
                        {doctor.specialtyName}
                      </p>
                      {doctor.biography && (
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          {doctor.biography}
                        </p>
                      )}
                    </div>
                    <Button
                      type="button"
                      className="h-10 w-full gap-2"
                      onClick={() => handleSelectDoctor(doctor)}
                    >
                      <span>Chọn bác sĩ</span>
                      <ArrowRight className="size-4" aria-hidden="true" />
                    </Button>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* STEP 3: DATE (VN TIMEZONE) & DURATION-MATCHED SLOTS */}
      {step === 3 && selectedService && selectedDoctor && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm text-muted-foreground">
              <strong className="font-semibold text-foreground">
                {selectedService.name}
              </strong>{' '}
              · {selectedDoctor.fullName} · Cần khung giờ{' '}
              <strong className="font-semibold text-foreground">
                {selectedService.slotMinutes} phút
              </strong>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => setStep(2)}
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              Đổi bác sĩ
            </Button>
          </div>

          <Card className="p-4 sm:p-5">
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="checkout-date">
                  Ngày khám (giờ Việt Nam UTC+7)
                </Label>
                <Input
                  id="checkout-date"
                  type="date"
                  min={todayStr}
                  value={selectedDate}
                  onChange={(event) => handleChangeDate(event.target.value)}
                  className="w-48"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-10 gap-1.5"
                onClick={() => setSlotRevision((v) => v + 1)}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                Làm mới khung giờ
              </Button>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              <Calendar
                className="mr-1 inline size-3.5 align-text-bottom"
                aria-hidden="true"
              />
              {formatVnDateFull(selectedDate)}
            </p>
          </Card>

          {loadingSlots ? (
            <LoadingState demo={isMock} />
          ) : slotsCurrent?.error ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>{slotsCurrent.error}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setSlotRevision((v) => v + 1)}
                >
                  Thử lại
                </Button>
              </AlertDescription>
            </Alert>
          ) : matchingSlots.length === 0 ? (
            <Card>
              <EmptyState
                title={
                  totalAvailableBeforeDurationFilter > 0
                    ? `Không có khung giờ ${selectedService.slotMinutes} phút phù hợp`
                    : 'Không có khung giờ trống trong ngày này'
                }
                description={
                  totalAvailableBeforeDurationFilter > 0
                    ? `Bác sĩ có lịch trong ngày nhưng thời lượng ca không khớp với dịch vụ ${selectedService.slotMinutes} phút. Vui lòng chọn ngày hoặc bác sĩ khác.`
                    : 'Vui lòng chọn ngày khác hoặc bác sĩ khác.'
                }
                showAction={false}
              />
            </Card>
          ) : (
            <Card className="p-4 sm:p-5">
              <h2 className="mb-3 text-sm font-semibold">
                Khung giờ khả dụng ({selectedService.slotMinutes} phút)
              </h2>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
                {matchingSlots.map((slot) => (
                  <Button
                    key={`${slot.scheduleId}-${slot.startsAt}`}
                    type="button"
                    variant={
                      selectedSlot?.startsAt === slot.startsAt &&
                      selectedSlot?.scheduleId === slot.scheduleId
                        ? 'default'
                        : 'outline'
                    }
                    className="h-11 justify-center tabular-nums"
                    onClick={() => handleSelectSlot(slot)}
                  >
                    {formatVnTimeRange(slot.startsAt, slot.endsAt)}
                  </Button>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}

      {/* STEP 4: CONFIRMATION & EXACT PRICE SUMMARY */}
      {step === 4 && selectedService && selectedDoctor && selectedSlot && (
        <form onSubmit={handleSubmitCheckout} noValidate className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Xác nhận lịch khám</h2>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => {
                priceReloadRef.current?.abort()
                setPriceChange(null)
                setStep(3)
              }}
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              Đổi khung giờ
            </Button>
          </div>

          {submitError && (
            <Alert variant="destructive" role="alert">
              <AlertCircle className="size-4" aria-hidden="true" />
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          )}

          {/* PAY-FINAL-01: Authoritative 409 CHECKOUT_PRICE_CHANGED comparison & explicit reconfirmation */}
          {priceChange && (
            <Card
              role="alert"
              data-testid="checkout-price-changed-panel"
              className="space-y-4 border-amber-500/60 bg-amber-500/5 p-4 sm:p-5"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle
                  className="mt-0.5 size-5 shrink-0 text-amber-600"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-foreground">
                    Giá hoặc tiền đặt cọc vừa thay đổi — chưa tạo lịch khám
                  </h3>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Hệ thống đã dừng yêu cầu đặt lịch để bảo vệ mức phí bạn đã
                    xem. Chưa có lịch khám, phiên giữ chỗ hay đơn thanh toán nào
                    được tạo.
                  </p>
                </div>
              </div>

              {priceChange.reloading ? (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  <span>
                    Đang tải mức giá và tiền đặt cọc mới nhất từ máy chủ...
                  </span>
                </div>
              ) : priceChange.serviceInactive ? (
                <div className="space-y-3 text-xs">
                  <p className="font-medium text-destructive">
                    Dịch vụ khám này vừa ngừng hoạt động và không còn khả dụng
                    để đặt lịch.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleDeclinePriceChange}
                  >
                    Quay lại chọn dịch vụ khác
                  </Button>
                </div>
              ) : priceChange.reloadError ? (
                <div className="space-y-3 text-xs">
                  <p className="font-medium text-destructive">
                    Không thể tải mức giá mới từ máy chủ:{' '}
                    {priceChange.reloadError}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        reloadAuthoritativeService(selectedService)
                      }
                    >
                      Tải lại giá mới
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={handleDeclinePriceChange}
                    >
                      Hủy & chọn dịch vụ khác
                    </Button>
                  </div>
                </div>
              ) : priceChange.updatedService ? (
                (() => {
                  const fresh = priceChange.updatedService
                  const oldHadDeposit = hasDeposit(priceChange.oldDepositVnd)
                  const newHasDeposit = hasDeposit(fresh.depositVnd)
                  const durationChanged =
                    fresh.slotMinutes !== priceChange.oldSlotMinutes
                  const paymentAllowed = canSubmitDepositCheckout(
                    isCheckoutEnabled,
                    isPaymentEnabled,
                    fresh.depositVnd,
                  )
                  return (
                    <div className="space-y-3 text-xs">
                      <div className="grid grid-cols-1 gap-2 rounded-lg border bg-background p-3 sm:grid-cols-3">
                        <div>
                          <p className="text-muted-foreground">Giá dịch vụ</p>
                          <p className="mt-1 tabular-nums">
                            <span className="text-muted-foreground line-through">
                              {formatVndCurrency(priceChange.oldPriceVnd)}
                            </span>{' '}
                            →{' '}
                            <strong className="text-foreground">
                              {formatVndCurrency(fresh.priceVnd)}
                            </strong>
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Tiền đặt cọc</p>
                          <p className="mt-1 tabular-nums">
                            <span className="text-muted-foreground line-through">
                              {formatVndCurrency(priceChange.oldDepositVnd)}
                            </span>{' '}
                            →{' '}
                            <strong className="text-primary">
                              {formatVndCurrency(fresh.depositVnd)}
                            </strong>
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">
                            Còn lại tại phòng khám
                          </p>
                          <p className="mt-1 tabular-nums">
                            <span className="text-muted-foreground line-through">
                              {formatVndCurrency(
                                checkoutRemainingVnd({
                                  priceVnd: priceChange.oldPriceVnd,
                                  depositVnd: priceChange.oldDepositVnd,
                                }),
                              )}
                            </span>{' '}
                            →{' '}
                            <strong className="text-foreground">
                              {formatVndCurrency(checkoutRemainingVnd(fresh))}
                            </strong>
                          </p>
                        </div>
                      </div>

                      {!oldHadDeposit && newHasDeposit && (
                        <p className="font-medium text-amber-800 dark:text-amber-200">
                          Lưu ý thay đổi quy trình: dịch vụ này hiện yêu cầu đặt
                          cọc trước ({formatVndCurrency(fresh.depositVnd)}) và
                          giữ chỗ 10 phút ở trạng thái Chờ thanh toán.
                        </p>
                      )}
                      {oldHadDeposit && !newHasDeposit && (
                        <p className="font-medium text-emerald-700 dark:text-emerald-300">
                          Lưu ý thay đổi quy trình: dịch vụ này hiện không còn
                          yêu cầu đặt cọc trước và sẽ chuyển thẳng sang trạng
                          thái Chờ xác nhận sau khi đặt.
                        </p>
                      )}

                      {durationChanged && (
                        <Alert variant="destructive" role="alert">
                          <AlertCircle className="size-4" aria-hidden="true" />
                          <AlertDescription className="text-xs">
                            Thời lượng dịch vụ đã thay đổi từ{' '}
                            {priceChange.oldSlotMinutes} phút sang{' '}
                            {fresh.slotMinutes} phút. Vui lòng chọn lại khung
                            giờ phù hợp với thời lượng mới.
                          </AlertDescription>
                        </Alert>
                      )}

                      {!paymentAllowed && (
                        <Alert variant="destructive" role="alert">
                          <AlertCircle className="size-4" aria-hidden="true" />
                          <AlertDescription className="text-xs">
                            Cổng thanh toán đặt cọc hiện chưa được kích hoạt nên
                            không thể tiếp tục với mức đặt cọc mới này. Vui lòng
                            hủy hoặc chọn dịch vụ không yêu cầu cọc.
                          </AlertDescription>
                        </Alert>
                      )}

                      {!durationChanged && paymentAllowed && (
                        <label className="flex items-start gap-2 rounded-md border bg-background p-2.5 leading-relaxed">
                          <input
                            id="checkout-price-reconfirm"
                            type="checkbox"
                            checked={priceChange.reconfirmed}
                            onChange={(e) =>
                              setPriceChange((prev) =>
                                prev
                                  ? { ...prev, reconfirmed: e.target.checked }
                                  : null,
                              )
                            }
                            className="mt-0.5 size-4 rounded border"
                          />
                          <span>
                            Tôi đã xem và đồng ý với mức giá mới (
                            <strong>{formatVndCurrency(fresh.priceVnd)}</strong>
                            ) và tiền đặt cọc mới (
                            <strong>
                              {formatVndCurrency(fresh.depositVnd)}
                            </strong>
                            ) để gửi yêu cầu đặt lịch mới.
                          </span>
                        </label>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {durationChanged ? (
                          <Button
                            type="button"
                            size="sm"
                            onClick={handleReselectSlotForUpdatedDuration}
                          >
                            Chọn lại khung giờ ({fresh.slotMinutes} phút)
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            disabled={
                              submitting ||
                              !priceChange.reconfirmed ||
                              !paymentAllowed
                            }
                            onClick={() => void handleConfirmUpdatedPrice()}
                          >
                            {submitting
                              ? 'Đang tạo yêu cầu đặt lịch mới...'
                              : 'Xác nhận giá mới & tiếp tục đặt lịch'}
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={submitting}
                          onClick={handleDeclinePriceChange}
                        >
                          Hủy & chọn dịch vụ khác
                        </Button>
                      </div>
                    </div>
                  )
                })()
              ) : null}
            </Card>
          )}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <Card className="space-y-4 p-4 sm:p-5 lg:col-span-7">
              <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Thông tin lịch khám
              </h3>
              <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted-foreground">
                    Dịch vụ khám
                  </dt>
                  <dd className="mt-0.5 font-medium">
                    {selectedService.name} ({selectedService.code})
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Bác sĩ</dt>
                  <dd className="mt-0.5 font-medium">
                    {selectedDoctor.fullName}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Ngày khám</dt>
                  <dd className="mt-0.5 font-medium">
                    {formatVnDateFull(selectedDate)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Khung giờ</dt>
                  <dd className="mt-0.5 font-medium tabular-nums">
                    {formatVnTimeRange(
                      selectedSlot.startsAt,
                      selectedSlot.endsAt,
                    )}{' '}
                    ({selectedService.slotMinutes} phút)
                  </dd>
                </div>
              </dl>

              {isReceptionist && (
                <div className="space-y-3 rounded-lg border bg-muted/20 p-3.5">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <UserRound
                      className="size-4 text-primary"
                      aria-hidden="true"
                    />
                    <span>Chọn bệnh nhân (Lễ tân đặt hộ)</span>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="checkout-patient-search">
                      Tìm hồ sơ bệnh nhân đang hoạt động
                    </Label>
                    <Input
                      id="checkout-patient-search"
                      value={patientSearch}
                      onChange={(event) => setPatientSearch(event.target.value)}
                      placeholder="Tìm theo mã, họ tên hoặc SĐT..."
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="checkout-patient-select">
                      Hồ sơ bệnh nhân
                    </Label>
                    <select
                      id="checkout-patient-select"
                      className={selectClass}
                      value={patientId}
                      onChange={(event) => {
                        setPatientId(event.target.value)
                        setFieldErrors((prev) => ({ ...prev, patientId: '' }))
                      }}
                      aria-invalid={Boolean(fieldErrors.patientId)}
                    >
                      <option value="">Chọn hồ sơ bệnh nhân</option>
                      {patients.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.patientCode} · {p.fullName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="checkout-patient-id-input">
                      Hoặc nhập trực tiếp ID bệnh nhân
                    </Label>
                    <Input
                      id="checkout-patient-id-input"
                      inputMode="numeric"
                      value={patientId}
                      onChange={(event) => {
                        setPatientId(event.target.value)
                        setFieldErrors((prev) => ({ ...prev, patientId: '' }))
                      }}
                      placeholder="VD: 50"
                      aria-invalid={Boolean(fieldErrors.patientId)}
                    />
                    {fieldErrors.patientId && (
                      <p className="text-xs text-destructive">
                        {fieldErrors.patientId}
                      </p>
                    )}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="checkout-reason">
                  Lý do khám / ghi chú (không bắt buộc)
                </Label>
                <Input
                  id="checkout-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  maxLength={500}
                  placeholder="Mô tả ngắn triệu chứng hoặc nhu cầu khám..."
                  aria-invalid={Boolean(fieldErrors.reason)}
                />
                {fieldErrors.reason && (
                  <p className="text-xs text-destructive">
                    {fieldErrors.reason}
                  </p>
                )}
              </div>
            </Card>

            <Card className="flex flex-col justify-between gap-4 p-4 sm:p-5 lg:col-span-5">
              <div className="space-y-4">
                <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  Tóm tắt chi phí (tham chiếu máy chủ)
                </h3>
                <dl className="space-y-2.5 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Giá dịch vụ</dt>
                    <dd className="font-medium tabular-nums">
                      {formatVndCurrency(selectedService.priceVnd)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Tiền đặt cọc</dt>
                    <dd className="font-semibold text-primary tabular-nums">
                      {formatVndCurrency(selectedService.depositVnd)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t pt-2.5">
                    <dt className="font-medium">
                      Số tiền còn lại tại phòng khám
                    </dt>
                    <dd className="font-semibold tabular-nums">
                      {formatVndCurrency(checkoutRemainingVnd(selectedService))}
                    </dd>
                  </div>
                </dl>

                <div className="rounded-lg border bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground">
                  <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
                    <ShieldCheck
                      className="size-4 text-primary"
                      aria-hidden="true"
                    />
                    <span>Chính sách giữ chỗ & hủy/đổi lịch</span>
                  </div>
                  {hasDeposit(selectedService.depositVnd) ? (
                    <p>
                      Khung giờ sẽ được giữ trong tối đa 10 phút ở trạng thái{' '}
                      <strong>Chờ thanh toán</strong>. Lịch chưa thể đổi giờ,
                      xác nhận hoặc tiếp đón cho đến khi hoàn tất đặt cọc. Nếu
                      hết hạn giữ chỗ, khung giờ sẽ tự giải phóng.
                    </p>
                  ) : (
                    <p>
                      Dịch vụ không yêu cầu đặt cọc trước. Sau khi gửi yêu cầu,
                      lịch sẽ ở trạng thái <strong>Chờ xác nhận</strong> và có
                      thể đổi hoặc hủy trước giờ khám theo quy định phòng khám.
                    </p>
                  )}
                </div>
              </div>

              {!canSubmitDepositCheckout(
                isCheckoutEnabled,
                isPaymentEnabled,
                selectedService.depositVnd,
              ) && (
                <Alert variant="destructive" role="alert">
                  <AlertCircle className="size-4" aria-hidden="true" />
                  <AlertDescription className="text-xs leading-relaxed">
                    Cổng thanh toán đặt cọc chưa được kích hoạt trên môi trường
                    này. Không thể tạo phiên giữ chỗ cần cọc để tránh gián đoạn
                    thanh toán; vui lòng chọn dịch vụ không yêu cầu đặt cọc hoặc
                    liên hệ lễ tân.
                  </AlertDescription>
                </Alert>
              )}

              <Button
                type="submit"
                disabled={
                  submitting ||
                  Boolean(priceChange) ||
                  !canSubmitDepositCheckout(
                    isCheckoutEnabled,
                    isPaymentEnabled,
                    selectedService.depositVnd,
                  )
                }
                className="h-11 w-full gap-2"
              >
                <span>
                  {submitting
                    ? 'Đang tạo yêu cầu đặt lịch...'
                    : hasDeposit(selectedService.depositVnd)
                      ? 'Tạo phiên giữ chỗ & Tiếp tục'
                      : 'Xác nhận đặt lịch khám'}
                </span>
                {!submitting && (
                  <ArrowRight className="size-4" aria-hidden="true" />
                )}
              </Button>
            </Card>
          </div>
        </form>
      )}
    </div>
  )
}
