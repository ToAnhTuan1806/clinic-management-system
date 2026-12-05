import { useEffect, useState } from 'react'
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  BarChart3,
  Clock,
  FileWarning,
  RefreshCw,
  Scale,
  Wallet,
} from 'lucide-react'
import { LoadingState } from '@/components/page-states'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { financeGateway } from '@/finance/gateway'
import {
  dateRangeError,
  financeErrorMessage,
  formatExactVndCurrency,
  formatSignedVndCurrency,
  isNegativeVnd,
  type DateRange,
  type FinancialReport,
} from '@/finance/model'
import { defaultDateRange } from '@/operations/api'
import { formatVnDateLabel } from '@/reports/api'
import {
  formatVnDateFull,
  fromUtcIsoToVnParts,
  getVnTodayString,
} from '@/schedule/model'

/** Converts an arbitrary-precision VND string into a 0..100 visual bar percentage without using Number for authoritative money display. */
function barPercentBigInt(valueStr: string, maxVal: bigint): number {
  if (maxVal <= 0n) return 0
  const absVal = valueStr.startsWith('-')
    ? BigInt(valueStr.slice(1))
    : BigInt(valueStr)
  if (absVal <= 0n) return 0
  const scaled = (absVal * 100n) / maxVal
  return Number(scaled > 100n ? 100n : scaled < 2n ? 2n : scaled)
}

function presetWeekRange(): DateRange {
  const today = getVnTodayString()
  const [y, m, d] = today.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const day = dt.getUTCDay()
  const diffToMonday = day === 0 ? 6 : day - 1
  const monday = new Date(dt.getTime() - diffToMonday * 86_400_000)
  return {
    from: monday.toISOString().slice(0, 10),
    to: today,
  }
}

function formatAsOf(iso: string): string {
  const parts = fromUtcIsoToVnParts(iso)
  return `${parts.time} · ${formatVnDateFull(parts.date)}`
}

export function FinancialReportPanel() {
  const [draft, setDraft] = useState<DateRange>(defaultDateRange)
  const [range, setRange] = useState<DateRange>(draft)
  const [revision, setRevision] = useState(0)
  const [validation, setValidation] = useState('')
  const key = `${range.from}:${range.to}:${revision}`
  const [resource, setResource] = useState<{
    key: string
    data?: FinancialReport
    error?: string
  } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void financeGateway
      .getFinancialReport(range, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResource({ key, data })
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setResource({ key, error: financeErrorMessage(error) })
        }
      })
    return () => controller.abort()
  }, [range, key])

  const current = resource?.key === key ? resource : null
  const data = current?.data
  const isMock = financeGateway.mode === 'mock'

  const applyPreset = (next: DateRange) => {
    setDraft(next)
    setValidation('')
    setRange(next)
    setRevision((v) => v + 1)
  }

  let maxDailyMag = 0n
  let maxServiceRev = 0n
  if (data) {
    for (const day of data.daily) {
      const r = BigInt(day.receivedVnd)
      const f = BigInt(day.refundedVnd)
      const n = day.netCashFlowVnd.startsWith('-')
        ? BigInt(day.netCashFlowVnd.slice(1))
        : BigInt(day.netCashFlowVnd)
      if (r > maxDailyMag) maxDailyMag = r
      if (f > maxDailyMag) maxDailyMag = f
      if (n > maxDailyMag) maxDailyMag = n
    }
    for (const svc of data.byService) {
      const rev = BigInt(svc.serviceRevenueVnd)
      if (rev > maxServiceRev) maxServiceRev = rev
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">Chỉ dành cho Quản trị viên (ADMIN)</Badge>
          {isMock && (
            <Badge variant="secondary" className="text-[11px]">
              DEMO · FINANCE MOCK
            </Badge>
          )}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRevision((v) => v + 1)}
          className="gap-1.5"
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          Làm mới báo cáo tài chính
        </Button>
      </div>

      {/* Vietnam Calendar Date Presets & Custom Range */}
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            Chọn nhanh (giờ Việt Nam):
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              const today = getVnTodayString()
              applyPreset({ from: today, to: today })
            }}
          >
            Hôm nay
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => applyPreset(presetWeekRange())}
          >
            Tuần này
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => applyPreset(defaultDateRange())}
          >
            Tháng này
          </Button>
        </div>

        <form
          className="flex flex-wrap items-end gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            const err = dateRangeError(draft)
            setValidation(err)
            if (err) return
            setRange({ ...draft })
            setRevision((v) => v + 1)
          }}
        >
          <div className="min-w-[140px] flex-1 space-y-1.5">
            <Label htmlFor="fin-report-from">Từ ngày</Label>
            <Input
              id="fin-report-from"
              type="date"
              className="h-10"
              value={draft.from}
              onChange={(e) => setDraft({ ...draft, from: e.target.value })}
              aria-invalid={Boolean(validation)}
            />
          </div>
          <div className="min-w-[140px] flex-1 space-y-1.5">
            <Label htmlFor="fin-report-to">Đến ngày</Label>
            <Input
              id="fin-report-to"
              type="date"
              className="h-10"
              value={draft.to}
              onChange={(e) => setDraft({ ...draft, to: e.target.value })}
              aria-invalid={Boolean(validation)}
            />
          </div>
          <Button type="submit" className="h-10">
            Áp dụng kỳ báo cáo
          </Button>
          <p className="w-full text-xs text-muted-foreground">
            Kỳ báo cáo theo lịch Việt Nam (Asia/Ho_Chi_Minh), tối đa 366 ngày.
          </p>
          {validation && (
            <Alert variant="destructive" role="alert" className="w-full">
              <AlertDescription>{validation}</AlertDescription>
            </Alert>
          )}
        </form>
      </Card>

      {!current ? (
        <LoadingState demo={isMock} />
      ) : current.error ? (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{current.error}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRevision((v) => v + 1)}
            >
              Thử lại
            </Button>
          </AlertDescription>
        </Alert>
      ) : data ? (
        <>
          {/* SECTION 1: REPORTING-PERIOD FLOWS */}
          <section
            aria-labelledby="fin-period-flows-heading"
            className="space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2
                  id="fin-period-flows-heading"
                  className="text-base font-semibold"
                >
                  Dòng tiền & Doanh thu trong kỳ ({data.from} → {data.to})
                </h2>
                <p className="text-xs text-muted-foreground">
                  Chỉ tính biên nhận đã xác minh, hoàn tiền đã hoàn tất
                  (COMPLETED) và hóa đơn nội bộ đã phát hành trong kỳ.
                </p>
              </div>
              <Badge variant="outline">Biến động trong kỳ</Badge>
            </div>

            <dl
              aria-label="Chỉ số dòng tiền trong kỳ"
              className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
            >
              <Card className="gap-0 p-5">
                <div className="mb-3 flex size-9 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                  <ArrowDownLeft className="size-4" aria-hidden="true" />
                </div>
                <dt className="text-xs text-muted-foreground">
                  Tổng tiền thực thu
                </dt>
                <dd className="mt-1.5 text-2xl font-bold tabular-nums">
                  {formatExactVndCurrency(data.summary.grossReceivedVnd)}
                </dd>
              </Card>

              <Card className="gap-0 p-5">
                <div className="mb-3 flex size-9 items-center justify-center rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-400">
                  <ArrowUpRight className="size-4" aria-hidden="true" />
                </div>
                <dt className="text-xs text-muted-foreground">
                  Tổng tiền đã hoàn (COMPLETED)
                </dt>
                <dd className="mt-1.5 text-2xl font-bold tabular-nums">
                  {formatExactVndCurrency(data.summary.completedRefundVnd)}
                </dd>
              </Card>

              <Card className="gap-0 p-5">
                <div className="mb-3 flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Scale className="size-4" aria-hidden="true" />
                </div>
                <dt className="text-xs text-muted-foreground">
                  Dòng tiền ròng (Thực thu − Đã hoàn)
                </dt>
                <dd
                  className={`mt-1.5 text-2xl font-bold tabular-nums ${
                    isNegativeVnd(data.summary.netCashFlowVnd)
                      ? 'text-destructive'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {formatSignedVndCurrency(data.summary.netCashFlowVnd)}
                </dd>
              </Card>

              <Card className="gap-0 p-5">
                <div className="mb-3 flex size-9 items-center justify-center rounded-xl bg-sky-500/10 text-sky-700 dark:text-sky-400">
                  <Banknote className="size-4" aria-hidden="true" />
                </div>
                <dt className="text-xs text-muted-foreground">
                  Doanh thu dịch vụ (hóa đơn phát hành)
                </dt>
                <dd className="mt-1.5 text-2xl font-bold tabular-nums">
                  {formatExactVndCurrency(data.summary.serviceRevenueVnd)}
                </dd>
              </Card>
            </dl>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Card className="flex items-center justify-between p-4 text-sm">
                <span className="text-muted-foreground">
                  Phí hủy lịch (hóa đơn CANCELLATION_FEE trong kỳ)
                </span>
                <strong className="tabular-nums">
                  {formatExactVndCurrency(data.summary.cancellationFeeVnd)}
                </strong>
              </Card>
              <Card className="flex items-center justify-between p-4 text-sm">
                <span className="text-muted-foreground">
                  Phí vắng mặt (hóa đơn NO_SHOW_FEE trong kỳ)
                </span>
                <strong className="tabular-nums">
                  {formatExactVndCurrency(data.summary.noShowFeeVnd)}
                </strong>
              </Card>
            </div>
          </section>

          {/* SECTION 2: CURRENT POINT-IN-TIME BALANCES AS OF asOf */}
          <section
            aria-labelledby="fin-current-balances-heading"
            className="space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2
                  id="fin-current-balances-heading"
                  className="text-base font-semibold"
                >
                  Số dư hiện tại (tính đến {formatAsOf(data.asOf)})
                </h2>
                <p className="text-xs text-muted-foreground">
                  Đây là số dư tại thời điểm hiện tại (asOf), không phải số dư
                  lịch sử cuối kỳ chọn. Công nợ chưa thu không phải tiền đã thực
                  thu.
                </p>
              </div>
              <Badge variant="secondary">Số dư hiện tại · asOf</Badge>
            </div>

            <dl
              aria-label="Số dư tài chính hiện tại"
              className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5"
            >
              <Card className="p-4">
                <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Wallet className="size-3.5" aria-hidden="true" />
                  <dt>Tiền cọc đang giữ</dt>
                </div>
                <dd className="text-lg font-bold tabular-nums">
                  {formatExactVndCurrency(data.summary.heldDepositVnd)}
                </dd>
              </Card>

              <Card className="p-4">
                <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Clock className="size-3.5" aria-hidden="true" />
                  <dt>Tiền chờ hoàn (chưa chuyển)</dt>
                </div>
                <dd className="text-lg font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                  {formatExactVndCurrency(data.summary.pendingRefundVnd)}
                </dd>
              </Card>

              <Card className="p-4">
                <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <FileWarning className="size-3.5" aria-hidden="true" />
                  <dt>Công nợ chưa thu</dt>
                </div>
                <dd className="text-lg font-bold text-primary tabular-nums">
                  {formatExactVndCurrency(data.summary.outstandingVnd)}
                </dd>
              </Card>

              <Card className="p-4">
                <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <AlertCircle className="size-3.5" aria-hidden="true" />
                  <dt>Tiền cần đối soát</dt>
                </div>
                <dd className="text-lg font-bold text-destructive tabular-nums">
                  {formatExactVndCurrency(data.summary.reconciliationVnd)}
                </dd>
              </Card>

              <Card className="p-4">
                <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <BarChart3 className="size-3.5" aria-hidden="true" />
                  <dt>Hoàn thành chưa lập hóa đơn</dt>
                </div>
                <dd className="text-lg font-bold tabular-nums">
                  {data.summary.completedUnbilledCount} lượt
                </dd>
              </Card>
            </dl>
          </section>

          {/* SECTION 3: DAILY CASH FLOW & SERVICE REVENUE CHARTS */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <Card className="space-y-4 p-5 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">
                  Dòng tiền theo ngày (Thực thu / Đã hoàn / Ròng)
                </h3>
                <Badge variant="secondary">{data.daily.length} ngày</Badge>
              </div>

              {data.daily.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Không có dữ liệu ngày trong khoảng thời gian đã chọn.
                </p>
              ) : (
                <div className="max-h-80 space-y-2.5 overflow-y-auto pr-1">
                  {data.daily
                    .filter(
                      (d, idx, arr) =>
                        arr.length <= 14 ||
                        d.receivedVnd !== '0' ||
                        d.refundedVnd !== '0' ||
                        d.serviceRevenueVnd !== '0' ||
                        idx === arr.length - 1,
                    )
                    .map((day) => {
                      const neg = isNegativeVnd(day.netCashFlowVnd)
                      return (
                        <div
                          key={day.date}
                          className="space-y-1 rounded-lg border p-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium">
                              {formatVnDateLabel(day.date)}
                            </span>
                            <span
                              className={`font-semibold tabular-nums ${
                                neg
                                  ? 'text-destructive'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              Ròng:{' '}
                              {formatSignedVndCurrency(day.netCashFlowVnd)}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                            <span>
                              Thu: {formatExactVndCurrency(day.receivedVnd)}
                            </span>
                            <span>
                              Hoàn: {formatExactVndCurrency(day.refundedVnd)}
                            </span>
                            <span>
                              Doanh thu:{' '}
                              {formatExactVndCurrency(day.serviceRevenueVnd)}
                            </span>
                          </div>
                          <div
                            className="flex h-2 w-full gap-1 overflow-hidden rounded-full bg-muted"
                            aria-hidden="true"
                          >
                            <div
                              className="h-full rounded-full bg-emerald-500"
                              style={{
                                width: `${barPercentBigInt(day.receivedVnd, maxDailyMag)}%`,
                              }}
                            />
                            <div
                              className="h-full rounded-full bg-amber-500"
                              style={{
                                width: `${barPercentBigInt(day.refundedVnd, maxDailyMag)}%`,
                              }}
                            />
                          </div>
                        </div>
                      )
                    })}
                </div>
              )}
            </Card>

            <Card className="space-y-4 p-5 lg:col-span-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">
                  Doanh thu theo dịch vụ (hóa đơn phát hành)
                </h3>
                <Badge variant="secondary">
                  {data.byService.length} dịch vụ
                </Badge>
              </div>

              {data.byService.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Chưa có doanh thu dịch vụ phát sinh trong kỳ báo cáo.
                </p>
              ) : (
                <ul className="space-y-3">
                  {data.byService.map((svc) => (
                    <li key={svc.medicalServiceId} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-medium">
                          {svc.serviceName}
                        </span>
                        <span className="shrink-0 font-semibold tabular-nums">
                          {formatExactVndCurrency(svc.serviceRevenueVnd)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>{svc.billCount} hóa đơn nội bộ</span>
                      </div>
                      <div
                        className="h-2 w-full overflow-hidden rounded-full bg-muted"
                        aria-hidden="true"
                      >
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{
                            width: `${barPercentBigInt(svc.serviceRevenueVnd, maxServiceRev)}%`,
                          }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      ) : null}
    </div>
  )
}
