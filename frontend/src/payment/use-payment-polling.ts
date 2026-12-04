import { useEffect, useRef } from 'react'
import { PaymentError, type PaymentOrder } from './model'

export const INITIAL_POLL_INTERVAL_MS = 4_000
export const PREPARING_POLL_INTERVAL_MS = 2_500
export const MAX_POLL_BACKOFF_MS = 30_000

/**
 * Pure polling delay calculator (FE-PAY10).
 * - Uses faster cadence while provider is preparing (NEW / IN_FLIGHT).
 * - Exponential backoff on consecutive transient errors (capped at 30s).
 * - Strictly honors Retry-After header when present.
 */
export function computeNextPollDelayMs({
  operationStatus,
  consecutiveErrors,
  retryAfterSeconds,
}: {
  operationStatus?: PaymentOrder['operationStatus']
  consecutiveErrors: number
  retryAfterSeconds?: number | null
}): number {
  if (
    typeof retryAfterSeconds === 'number' &&
    Number.isFinite(retryAfterSeconds) &&
    retryAfterSeconds > 0
  ) {
    return Math.min(
      MAX_POLL_BACKOFF_MS * 2,
      Math.max(1_000, retryAfterSeconds * 1_000),
    )
  }
  const base =
    operationStatus === 'NEW' || operationStatus === 'IN_FLIGHT'
      ? PREPARING_POLL_INTERVAL_MS
      : INITIAL_POLL_INTERVAL_MS
  if (consecutiveErrors <= 0) return base
  const factor = Math.min(8, 2 ** Math.min(consecutiveErrors, 3))
  return Math.min(MAX_POLL_BACKOFF_MS, base * factor)
}

export function isFatalPollingError(error: unknown): boolean {
  if (error instanceof PaymentError) {
    return (
      error.status === 401 ||
      error.status === 403 ||
      error.status === 404 ||
      error.code === 'PAYMENT_NOT_AVAILABLE' ||
      error.code === 'API_NOT_CONFIGURED'
    )
  }
  return false
}

/**
 * Non-overlapping payment status polling hook.
 * Strictly schedules next poll AFTER the prior request settles; pauses when tab is hidden;
 * refreshes immediately when tab becomes visible again; stops on terminal/fatal/unmount.
 */
export function usePaymentPolling({
  enabled,
  operationStatus,
  pollKey,
  onPoll,
}: {
  enabled: boolean
  operationStatus?: PaymentOrder['operationStatus']
  pollKey: string
  onPoll: (signal: AbortSignal) => Promise<void>
}) {
  const onPollRef = useRef(onPoll)
  const opStatusRef = useRef(operationStatus)

  useEffect(() => {
    onPollRef.current = onPoll
    opStatusRef.current = operationStatus
  }, [onPoll, operationStatus])

  useEffect(() => {
    if (!enabled) return

    let disposed = false
    let inFlight = false
    let consecutiveErrors = 0
    let timerId: number | null = null
    let activeController: AbortController | null = null

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId)
        timerId = null
      }
    }

    const scheduleNext = (retryAfterSeconds: number | null = null) => {
      if (disposed) return
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return
      }
      clearTimer()
      const delay = computeNextPollDelayMs({
        operationStatus: opStatusRef.current,
        consecutiveErrors,
        retryAfterSeconds,
      })
      timerId = window.setTimeout(() => {
        void runOnce()
      }, delay)
    }

    const runOnce = async () => {
      if (disposed || inFlight) return
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return
      }
      inFlight = true
      const controller = new AbortController()
      activeController = controller
      let retryAfterSeconds: number | null = null
      let fatal = false

      try {
        await onPollRef.current(controller.signal)
        consecutiveErrors = 0
      } catch (error) {
        if (
          disposed ||
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return
        }
        if (isFatalPollingError(error)) {
          fatal = true
        } else {
          consecutiveErrors += 1
          if (error instanceof PaymentError) {
            retryAfterSeconds = error.retryAfterSeconds
          }
        }
      } finally {
        inFlight = false
        if (activeController === controller) {
          activeController = null
        }
      }

      if (!disposed && !fatal) {
        scheduleNext(retryAfterSeconds)
      }
    }

    const handleVisibility = () => {
      if (disposed) return
      if (document.visibilityState === 'hidden') {
        clearTimer()
      } else {
        clearTimer()
        void runOnce()
      }
    }

    document.addEventListener('visibilitychange', handleVisibility)
    scheduleNext()

    return () => {
      disposed = true
      clearTimer()
      activeController?.abort()
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [enabled, pollKey])
}
