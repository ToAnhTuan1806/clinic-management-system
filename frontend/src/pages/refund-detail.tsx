import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { useAuth } from '@/auth/context'
import { useSubmission } from '@/auth/use-submission'
import { LoadingState } from '@/components/page-states'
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
import {
  canManageRefunds,
  generateFinanceRequestKey,
  isFinanceEnabled,
  validFinanceReference,
} from '@/finance/model'
import { refundGateway } from '@/refunds/gateway'
import {
  canApproveRefund,
  canCompleteRefund,
  canMarkRefundReview,
  financeErrorMessage,
  formatVndCurrency,
  refundReasonLabels,
  refundStatusLabels,
  type RefundRecord,
} from '@/refunds/model'
import { formatVnDateFull, fromUtcIsoToVnParts } from '@/schedule/model'

function formatInstant(iso: string | null): string {
  if (!iso) return '—'
  const parts = fromUtcIsoToVnParts(iso)
  return `${parts.time} · ${formatVnDateFull(parts.date)}`
}

export default function RefundDetailPage() {
  const { version } = useAuth()
  const { id = '' } = useParams()
  return <RefundDetailWorkspace key={`${version}:${id}`} refundId={id} />
}

function RefundDetailWorkspace({ refundId }: { refundId: string }) {
  const { user } = useAuth()
  const isAdmin = canManageRefunds(user)

  const [refund, setRefund] = useState<RefundRecord | null>(null)
  const [loading, setLoading] = useState(isFinanceEnabled)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [actionNotice, setActionNotice] = useState('')
  const [actionError, setActionError] = useState('')

  const [approveOpen, setApproveOpen] = useState(false)
  const [completeOpen, setCompleteOpen] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)

  const [transferReference, setTransferReference] = useState('')
  const [externalConfirmed, setExternalConfirmed] = useState(false)
  const [reviewReason, setReviewReason] = useState('TRANSFER_RESULT_UNKNOWN')

  const completeKeyRef = useRef<{ sig: string; key: string }>({
    sig: '',
    key: generateFinanceRequestKey(),
  })
  const controllerRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)
  const { pending: mutating, run: runMutation } = useSubmission()

  const fetchRefund = useCallback(
    async (background = false) => {
      if (!isFinanceEnabled) return
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      const seq = ++seqRef.current
      if (background) setRefreshing(true)
      else setLoading(true)
      setError('')

      try {
        const fresh = await refundGateway.get(refundId, controller.signal)
        if (controller.signal.aborted || seq !== seqRef.current) return
        setRefund(fresh)
      } catch (err) {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setError(financeErrorMessage(err))
      } finally {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [refundId],
  )

  useEffect(() => {
    if (!isFinanceEnabled) return
    const controller = new AbortController()
    controllerRef.current = controller
    const seq = ++seqRef.current
    void refundGateway
      .get(refundId, controller.signal)
      .then((fresh) => {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setRefund(fresh)
          setLoading(false)
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setError(financeErrorMessage(err))
          setLoading(false)
        }
      })
    return () => controller.abort()
  }, [refundId])

  const handleApprove = async () => {
    if (!refund || !isAdmin) return
    setActionError('')
    setActionNotice('')
    await runMutation(async (signal) => {
      try {
        const updated = await refundGateway.approve(
          refund.id,
          { expectedVersion: refund.version },
          signal,
        )
        setRefund(updated)
        setApproveOpen(false)
        setActionNotice(
          'Đã duyệt yêu cầu hoàn tiền (trạng thái: Đã duyệt, chờ chuyển tiền). Lưu ý: bước duyệt chưa đồng nghĩa đã hoàn tiền.',
        )
      } catch (err) {
        setActionError(financeErrorMessage(err))
        void fetchRefund(true)
      }
    })
  }

  const handleComplete = async () => {
    if (!refund || !isAdmin) return
    const ref = transferReference.trim()
    if (!ref) {
      setActionError(
        'Vui lòng nhập mã tham chiếu giao dịch chuyển tiền thực tế.',
      )
      return
    }
    if (!validFinanceReference(ref)) {
      setActionError(
        'Mã tham chiếu phải bắt đầu bằng chữ hoặc số và chỉ gồm chữ, số hoặc ._:/- (tối đa 128 ký tự).',
      )
      return
    }
    if (!externalConfirmed) {
      setActionError(
        'Vui lòng xác nhận giao dịch chuyển tiền đã được thực hiện và đối chiếu bên ngoài ClinicOS.',
      )
      return
    }
    setActionError('')
    setActionNotice('')
    const sig = `${refund.id}:${refund.version}:${ref}`
    if (completeKeyRef.current.sig !== sig) {
      completeKeyRef.current = { sig, key: generateFinanceRequestKey() }
    }
    await runMutation(async (signal) => {
      try {
        const updated = await refundGateway.complete(
          refund.id,
          {
            expectedVersion: refund.version,
            transferReference: ref,
            requestKey: completeKeyRef.current.key,
          },
          signal,
        )
        setRefund(updated)
        setCompleteOpen(false)
        setTransferReference('')
        setExternalConfirmed(false)
        setActionNotice(
          `Đã ghi nhận hoàn tất hoàn tiền ${formatVndCurrency(updated.amountVnd)} theo mã tham chiếu ngân hàng.`,
        )
      } catch (err) {
        setActionError(financeErrorMessage(err))
        void fetchRefund(true)
      }
    })
  }

  const handleMarkReview = async () => {
    if (!refund || !isAdmin) return
    const reason = reviewReason.trim()
    if (!reason) {
      setActionError('Vui lòng nhập lý do chuyển đối soát.')
      return
    }
    setActionError('')
    setActionNotice('')
    await runMutation(async (signal) => {
      try {
        const updated = await refundGateway.markReview(
          refund.id,
          { expectedVersion: refund.version, reason },
          signal,
        )
        setRefund(updated)
        setReviewOpen(false)
        setActionNotice(
          'Đã chuyển yêu cầu hoàn tiền sang trạng thái Cần đối soát (giữ nguyên phần tiền dự trữ, không chuyển lại khi chưa xác minh).',
        )
      } catch (err) {
        setActionError(financeErrorMessage(err))
        void fetchRefund(true)
      }
    })
  }

  if (!isFinanceEnabled) {
    return (
      <Card className="space-y-4 p-6">
        <h1 className="text-xl font-semibold">
          Tính năng hoàn tiền chưa được kích hoạt
        </h1>
        <Button asChild variant="outline">
          <Link to="/appointments">Quay lại lịch hẹn</Link>
        </Button>
      </Card>
    )
  }

  if (loading && !refund) {
    return <LoadingState demo={refundGateway.mode === 'mock'} />
  }

  if (!refund) {
    return (
      <div className="space-y-4">
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>
            {error || 'Không tìm thấy yêu cầu hoàn tiền.'}
          </AlertDescription>
        </Alert>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void fetchRefund(false)}
          >
            Thử lại
          </Button>
          <Button asChild variant="outline">
            <Link to="/refunds">Danh sách hoàn tiền</Link>
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="-ml-2 mb-1 gap-1 text-muted-foreground"
          >
            <Link to="/refunds">
              <ChevronLeft className="size-4" aria-hidden="true" />
              Danh sách hoàn tiền
            </Link>
          </Button>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Yêu cầu hoàn tiền #{refund.id}
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Biên nhận #{refund.receiptId}
            {refund.appointmentId ? ` · Lịch hẹn #${refund.appointmentId}` : ''}
            {refund.paymentId ? ` · Thanh toán #${refund.paymentId}` : ''} · v
            {refund.version}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={
              refund.status === 'COMPLETED'
                ? 'default'
                : refund.status === 'REVIEW'
                  ? 'destructive'
                  : 'outline'
            }
          >
            {refundStatusLabels[refund.status]}
          </Badge>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={refreshing}
            onClick={() => void fetchRefund(true)}
            className="gap-1.5"
          >
            <RefreshCw
              className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Làm mới
          </Button>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {actionNotice && (
        <Alert role="status">
          <CheckCircle2
            className="size-4 text-emerald-600"
            aria-hidden="true"
          />
          <AlertDescription className="text-xs leading-relaxed">
            {actionNotice}
          </AlertDescription>
        </Alert>
      )}

      {/* Status-specific guidance */}
      {refund.status === 'APPROVED' && (
        <Alert role="status">
          <AlertTriangle className="size-4 text-amber-600" aria-hidden="true" />
          <AlertDescription className="text-xs leading-relaxed">
            <strong>Đã duyệt, chờ chuyển tiền:</strong> Yêu cầu đã được duyệt
            nhưng chưa hoàn tất chuyển tiền. Chỉ ghi nhận hoàn tất sau khi đã
            chuyển khoản và xác minh thành công bên ngoài ClinicOS.
          </AlertDescription>
        </Alert>
      )}

      {refund.status === 'REVIEW' && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription className="text-xs leading-relaxed">
            <strong>Cần đối soát hoàn tiền:</strong>{' '}
            {refund.reviewReason || 'Kết quả chuyển khoản chưa xác định'}. Phần
            tiền dự trữ vẫn được giữ nguyên —{' '}
            <strong>không lặp lại lệnh chuyển tiền</strong> trước khi xác minh
            sao kê ngân hàng. Trạng thái REVIEW không đồng nghĩa đã hoàn tiền.
          </AlertDescription>
        </Alert>
      )}

      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b pb-3">
          <div>
            <p className="text-xs text-muted-foreground">Số tiền hoàn</p>
            <p className="text-2xl font-bold text-primary tabular-nums">
              {formatVndCurrency(refund.amountVnd)}
            </p>
          </div>
          {refund.policyVersion && (
            <Badge variant="secondary">Chính sách {refund.policyVersion}</Badge>
          )}
        </div>

        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">Lý do hoàn tiền</dt>
            <dd className="font-medium">{refundReasonLabels[refund.reason]}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Trạng thái</dt>
            <dd className="font-medium">{refundStatusLabels[refund.status]}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Biên nhận gốc</dt>
            <dd className="font-mono font-medium">#{refund.receiptId}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Lịch hẹn liên kết</dt>
            <dd className="font-mono font-medium">
              {refund.appointmentId
                ? `#${refund.appointmentId}`
                : 'Chưa gắn lịch'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Thời điểm yêu cầu</dt>
            <dd className="text-xs">{formatInstant(refund.requestedAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Thời điểm duyệt</dt>
            <dd className="text-xs">{formatInstant(refund.approvedAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              Thời điểm hoàn tất
            </dt>
            <dd className="text-xs">{formatInstant(refund.completedAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Phiên bản bản ghi</dt>
            <dd className="font-mono text-xs">v{refund.version}</dd>
          </div>
        </dl>

        {/* ADMIN-only state transition controls (NEVER visible to PATIENT/RECEPTIONIST/DOCTOR) */}
        {isAdmin && (
          <div className="mt-5 flex flex-wrap items-center gap-2 border-t pt-4">
            {canApproveRefund(refund.status) && (
              <Button
                type="button"
                size="sm"
                disabled={mutating}
                onClick={() => {
                  setActionError('')
                  setApproveOpen(true)
                }}
                className="gap-1.5"
              >
                <ShieldCheck className="size-4" aria-hidden="true" />
                Duyệt hoàn tiền
              </Button>
            )}
            {canCompleteRefund(refund.status) && (
              <Button
                type="button"
                size="sm"
                disabled={mutating}
                onClick={() => {
                  setActionError('')
                  setCompleteOpen(true)
                }}
                className="gap-1.5"
              >
                <CheckCircle2 className="size-4" aria-hidden="true" />
                Ghi nhận đã chuyển tiền
              </Button>
            )}
            {canMarkRefundReview(refund.status) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={mutating}
                onClick={() => {
                  setActionError('')
                  setReviewOpen(true)
                }}
                className="gap-1.5 text-destructive hover:text-destructive"
              >
                <AlertTriangle className="size-4" aria-hidden="true" />
                Chuyển đối soát (REVIEW)
              </Button>
            )}
          </div>
        )}
      </Card>

      {/* Dialog: ADMIN Approval */}
      {isAdmin && (
        <Dialog
          open={approveOpen}
          onOpenChange={(open) => !mutating && setApproveOpen(open)}
        >
          <DialogContent className="max-w-md" closeDisabled={mutating}>
            <DialogTitle>Xác nhận duyệt hoàn tiền #{refund.id}</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Số tiền: <strong>{formatVndCurrency(refund.amountVnd)}</strong> ·
              expectedVersion = {refund.version}
            </DialogDescription>
            {actionError && (
              <Alert variant="destructive" role="alert" className="my-2">
                <AlertDescription className="text-xs">
                  {actionError}
                </AlertDescription>
              </Alert>
            )}
            <p className="my-3 text-xs leading-relaxed text-muted-foreground">
              Duyệt yêu cầu chuyển trạng thái sang{' '}
              <strong>Đã duyệt, chờ chuyển tiền</strong>. Hệ thống không tự động
              chuyển tiền ngân hàng.
            </p>
            <div className="flex justify-end gap-2 border-t pt-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={mutating}
                onClick={() => setApproveOpen(false)}
              >
                Hủy
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={mutating}
                onClick={() => void handleApprove()}
              >
                {mutating ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  'Xác nhận duyệt'
                )}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Dialog: ADMIN Completion (manual bank reference + explicit confirmation) */}
      {isAdmin && (
        <Dialog
          open={completeOpen}
          onOpenChange={(open) => !mutating && setCompleteOpen(open)}
        >
          <DialogContent className="max-w-md" closeDisabled={mutating}>
            <DialogTitle>
              Ghi nhận hoàn tất chuyển tiền #{refund.id}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Số tiền hoàn:{' '}
              <strong>{formatVndCurrency(refund.amountVnd)}</strong> ·
              expectedVersion = {refund.version}
            </DialogDescription>
            {actionError && (
              <Alert variant="destructive" role="alert" className="my-2">
                <AlertDescription className="text-xs">
                  {actionError}
                </AlertDescription>
              </Alert>
            )}
            <div className="my-3 space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="refund-transfer-ref">
                  Mã tham chiếu giao dịch chuyển tiền thực tế *
                </Label>
                <Input
                  id="refund-transfer-ref"
                  value={transferReference}
                  onChange={(e) => setTransferReference(e.target.value)}
                  maxLength={128}
                  placeholder="VD: FT2633801928374"
                />
              </div>
              <label className="flex items-start gap-2 text-xs leading-relaxed">
                <input
                  type="checkbox"
                  checked={externalConfirmed}
                  onChange={(e) => setExternalConfirmed(e.target.checked)}
                  className="mt-0.5 size-4 rounded border"
                />
                <span>
                  Tôi xác nhận giao dịch chuyển tiền hoàn trả đã được thực hiện
                  và đối chiếu thành công bên ngoài ClinicOS (API này chỉ ghi
                  nhận sổ cái, không gửi tiền).
                </span>
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t pt-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={mutating}
                onClick={() => setCompleteOpen(false)}
              >
                Hủy
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={
                  mutating || !transferReference.trim() || !externalConfirmed
                }
                onClick={() => void handleComplete()}
              >
                {mutating ? 'Đang ghi nhận...' : 'Xác nhận đã hoàn tiền'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Dialog: ADMIN Mark REVIEW */}
      {isAdmin && (
        <Dialog
          open={reviewOpen}
          onOpenChange={(open) => !mutating && setReviewOpen(open)}
        >
          <DialogContent className="max-w-md" closeDisabled={mutating}>
            <DialogTitle>Chuyển đối soát hoàn tiền #{refund.id}</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Giữ nguyên tiền dự trữ và cảnh báo không chuyển khoản lặp lại khi
              chưa xác minh kết quả ngân hàng.
            </DialogDescription>
            {actionError && (
              <Alert variant="destructive" role="alert" className="my-2">
                <AlertDescription className="text-xs">
                  {actionError}
                </AlertDescription>
              </Alert>
            )}
            <div className="my-3 space-y-1.5">
              <Label htmlFor="refund-review-reason">Lý do cần đối soát *</Label>
              <select
                id="refund-review-reason"
                value={reviewReason}
                onChange={(e) => setReviewReason(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="TRANSFER_RESULT_UNKNOWN">
                  Kết quả chuyển tiền chưa xác định (TRANSFER_RESULT_UNKNOWN)
                </option>
              </select>
            </div>
            <div className="flex justify-end gap-2 border-t pt-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={mutating}
                onClick={() => setReviewOpen(false)}
              >
                Hủy
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={mutating || !reviewReason.trim()}
                onClick={() => void handleMarkReview()}
              >
                {mutating ? 'Đang chuyển...' : 'Xác nhận chuyển REVIEW'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
