import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AlertDialog } from 'radix-ui'
import { AlertCircle, AlertTriangle, Check, Loader2 } from 'lucide-react'
import { getAuthSnapshot, subscribeAuth } from '@/auth/session-store'
import { DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  PatientError,
  patientMessage,
  validatePatient,
  type Patient,
  type PatientDraft,
  type PatientFieldErrors,
  type PatientGateway,
  type Sex,
} from '@/patient/model'

export const selectClass =
  'h-11 w-full rounded-lg border border-input bg-background px-3 text-sm ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50'

interface PendingDuplicate {
  patientId: string | undefined
  draft: PatientDraft
  sessionVersion: number
}

export function PatientEditor({
  patient,
  gateway,
  onSaved,
  onBusy,
}: {
  patient?: Patient
  gateway: PatientGateway
  onSaved: () => void
  onBusy: (busy: boolean) => void
}) {
  const isEditing = Boolean(patient)
  const auth = useSyncExternalStore(subscribeAuth, getAuthSnapshot)
  const authVersion = auth.version

  const [draft, setDraft] = useState<PatientDraft>({
    patientCode: patient?.patientCode ?? '',
    fullName: patient?.fullName ?? '',
    dateOfBirth: patient?.dateOfBirth ?? '',
    sex: patient?.sex ?? 'FEMALE',
    phone: patient?.phone ?? '',
    address: patient?.address ?? '',
    userId: patient?.userId ?? '',
  })

  const [errors, setErrors] = useState<PatientFieldErrors>({})
  const [submitting, setSubmitting] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [pendingDuplicate, setPendingDuplicate] =
    useState<PendingDuplicate | null>(null)

  const submittingRef = useRef(false)
  const controllerRef = useRef<AbortController | null>(null)

  const activeDuplicate =
    pendingDuplicate &&
    pendingDuplicate.patientId === patient?.id &&
    pendingDuplicate.sessionVersion === authVersion
      ? pendingDuplicate
      : null

  useEffect(() => {
    onBusy(submitting || Boolean(activeDuplicate))
  }, [onBusy, submitting, activeDuplicate])

  useEffect(() => {
    return () => {
      controllerRef.current?.abort()
      controllerRef.current = null
      submittingRef.current = false
      onBusy(false)
    }
  }, [patient?.id, authVersion, onBusy])

  const handleChange = (field: keyof PatientDraft, value: string) => {
    setDraft((prev) => ({
      ...prev,
      [field]: field === 'patientCode' ? value.toUpperCase() : value,
    }))
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: undefined }))
    }
    setServerError(null)
    setPendingDuplicate(null)
  }

  const submitDraft = async (
    submittedDraft: PatientDraft,
    acknowledgeDuplicate: boolean,
  ) => {
    if (submittingRef.current) return

    const validationErrors = validatePatient(submittedDraft)
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors)
      setPendingDuplicate(null)
      const firstField = Object.keys(validationErrors)[0]
      document.getElementById(`patient-field-${firstField}`)?.focus()
      return
    }

    const requestSessionVersion = getAuthSnapshot().version
    const requestPatientId = patient?.id
    const snapshot: PatientDraft = { ...submittedDraft }

    submittingRef.current = true
    setSubmitting(true)
    setServerError(null)

    const controller = new AbortController()
    controllerRef.current = controller
    try {
      await gateway.savePatient(
        requestPatientId,
        snapshot,
        controller.signal,
        acknowledgeDuplicate ? { acknowledgeDuplicate: true } : undefined,
      )
      if (
        controller.signal.aborted ||
        getAuthSnapshot().version !== requestSessionVersion
      ) {
        return
      }
      setPendingDuplicate(null)
      onSaved()
    } catch (error) {
      if (
        controller.signal.aborted ||
        getAuthSnapshot().version !== requestSessionVersion ||
        (error instanceof DOMException && error.name === 'AbortError')
      ) {
        return
      }
      if (
        !acknowledgeDuplicate &&
        error instanceof PatientError &&
        error.code === 'POSSIBLE_DUPLICATE_PATIENT'
      ) {
        setPendingDuplicate({
          patientId: requestPatientId,
          draft: snapshot,
          sessionVersion: requestSessionVersion,
        })
        return
      }
      setPendingDuplicate(null)
      const msg = patientMessage(error)
      setServerError(msg)
      if (
        error &&
        typeof error === 'object' &&
        'fields' in error &&
        error.fields
      ) {
        setErrors(error.fields as PatientFieldErrors)
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null
        submittingRef.current = false
        if (!controller.signal.aborted) {
          setSubmitting(false)
        }
      }
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await submitDraft(draft, false)
  }

  const handleCancelDuplicate = () => {
    if (submittingRef.current) return
    setPendingDuplicate(null)
  }

  const handleConfirmDuplicate = () => {
    if (!activeDuplicate || submittingRef.current) return
    if (
      activeDuplicate.patientId !== patient?.id ||
      activeDuplicate.sessionVersion !== getAuthSnapshot().version
    ) {
      setPendingDuplicate(null)
      return
    }
    void submitDraft(activeDuplicate.draft, true)
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      <div>
        <DialogTitle className="text-xl font-semibold">
          {isEditing ? 'Cập nhật hồ sơ bệnh nhân' : 'Thêm hồ sơ bệnh nhân mới'}
        </DialogTitle>
        <DialogDescription className="mt-1.5 text-sm text-muted-foreground">
          {isEditing
            ? 'Chỉnh sửa thông tin hành chính của bệnh nhân.'
            : 'Nhập thông tin ban đầu để tạo hồ sơ bệnh nhân tại phòng khám.'}
        </DialogDescription>
      </div>

      {serverError && (
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertDescription>{serverError}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="patient-field-patientCode">
            Mã bệnh nhân <span className="text-destructive">*</span>
          </Label>
          <Input
            id="patient-field-patientCode"
            value={draft.patientCode}
            onChange={(e) => handleChange('patientCode', e.target.value)}
            placeholder="VD: BN000123"
            disabled={submitting}
            aria-invalid={Boolean(errors.patientCode)}
            className="font-mono uppercase"
          />
          {errors.patientCode && (
            <p className="text-xs font-medium text-destructive" role="alert">
              {errors.patientCode}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="patient-field-fullName">
            Họ và tên <span className="text-destructive">*</span>
          </Label>
          <Input
            id="patient-field-fullName"
            value={draft.fullName}
            onChange={(e) => handleChange('fullName', e.target.value)}
            placeholder="VD: Nguyễn Văn An"
            disabled={submitting}
            aria-invalid={Boolean(errors.fullName)}
          />
          {errors.fullName && (
            <p className="text-xs font-medium text-destructive" role="alert">
              {errors.fullName}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="patient-field-dateOfBirth">Ngày sinh</Label>
          <Input
            id="patient-field-dateOfBirth"
            type="date"
            value={draft.dateOfBirth}
            onChange={(e) => handleChange('dateOfBirth', e.target.value)}
            disabled={submitting}
            aria-invalid={Boolean(errors.dateOfBirth)}
          />
          {errors.dateOfBirth && (
            <p className="text-xs font-medium text-destructive" role="alert">
              {errors.dateOfBirth}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="patient-field-sex">Giới tính</Label>
          <select
            id="patient-field-sex"
            value={draft.sex}
            onChange={(e) => handleChange('sex', e.target.value as Sex)}
            disabled={submitting}
            className={selectClass}
          >
            <option value="FEMALE">Nữ</option>
            <option value="MALE">Nam</option>
            <option value="OTHER">Khác</option>
            <option value="UNKNOWN">Chưa xác định</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="patient-field-phone">Số điện thoại</Label>
          <Input
            id="patient-field-phone"
            type="tel"
            value={draft.phone}
            onChange={(e) => handleChange('phone', e.target.value)}
            placeholder="VD: 0912345678"
            disabled={submitting}
            aria-invalid={Boolean(errors.phone)}
          />
          {errors.phone && (
            <p className="text-xs font-medium text-destructive" role="alert">
              {errors.phone}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="patient-field-userId">
            ID tài khoản liên kết (tùy chọn)
          </Label>
          <Input
            id="patient-field-userId"
            value={draft.userId}
            onChange={(e) => handleChange('userId', e.target.value)}
            placeholder="VD: 10"
            disabled={submitting}
            aria-invalid={Boolean(errors.userId)}
          />
          {errors.userId && (
            <p className="text-xs font-medium text-destructive" role="alert">
              {errors.userId}
            </p>
          )}
        </div>

        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="patient-field-address">Địa chỉ</Label>
          <Input
            id="patient-field-address"
            value={draft.address}
            onChange={(e) => handleChange('address', e.target.value)}
            placeholder="VD: 123 Phố Huế, Hai Bà Trưng, Hà Nội"
            disabled={submitting}
            aria-invalid={Boolean(errors.address)}
          />
          {errors.address && (
            <p className="text-xs font-medium text-destructive" role="alert">
              {errors.address}
            </p>
          )}
        </div>
      </div>

      <div className="flex justify-end gap-3 pt-4 border-t">
        <Button type="submit" disabled={submitting} className="min-w-28 gap-2">
          {submitting ? (
            <>
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              <span>Đang lưu…</span>
            </>
          ) : (
            <>
              <Check className="size-4" aria-hidden="true" />
              <span>{isEditing ? 'Lưu thay đổi' : 'Tạo hồ sơ'}</span>
            </>
          )}
        </Button>
      </div>

      <AlertDialog.Root
        open={Boolean(activeDuplicate)}
        onOpenChange={(open) => {
          if (!open) handleCancelDuplicate()
        }}
      >
        {activeDuplicate && (
          <AlertDialog.Portal>
            <AlertDialog.Overlay className="fixed inset-0 z-[60] bg-black/50" />
            <AlertDialog.Content
              className="fixed top-1/2 left-1/2 z-[60] max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border bg-popover p-6 text-popover-foreground shadow-xl"
              onEscapeKeyDown={(event) => {
                if (submittingRef.current) event.preventDefault()
              }}
            >
              <div className="flex items-start gap-3">
                <AlertTriangle
                  className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400"
                  aria-hidden="true"
                />
                <div className="space-y-2">
                  <AlertDialog.Title className="text-lg font-semibold">
                    Có thể trùng hồ sơ bệnh nhân
                  </AlertDialog.Title>
                  <AlertDialog.Description className="text-sm leading-relaxed text-muted-foreground">
                    Hệ thống phát hiện có hồ sơ bệnh nhân khác trùng họ tên,
                    ngày sinh và số điện thoại. Vui lòng kiểm tra lại thông tin
                    trước khi lưu để tránh tạo hồ sơ trùng lặp, hoặc xác nhận
                    nếu bạn vẫn muốn tiếp tục lưu.
                  </AlertDialog.Description>
                </div>
              </div>

              <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
                <AlertDialog.Cancel asChild>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11"
                    disabled={submitting}
                    onClick={handleCancelDuplicate}
                  >
                    Kiểm tra lại
                  </Button>
                </AlertDialog.Cancel>
                <Button
                  type="button"
                  className="h-11 gap-2"
                  disabled={submitting}
                  onClick={handleConfirmDuplicate}
                >
                  {submitting ? (
                    <>
                      <Loader2
                        className="size-4 animate-spin"
                        aria-hidden="true"
                      />
                      <span>Đang lưu…</span>
                    </>
                  ) : (
                    <span>Vẫn tiếp tục lưu</span>
                  )}
                </Button>
              </div>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        )}
      </AlertDialog.Root>
    </form>
  )
}
