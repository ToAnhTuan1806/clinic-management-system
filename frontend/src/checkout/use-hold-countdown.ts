import { useEffect, useRef, useState } from 'react'

/**
 * Pure server-anchored remaining milliseconds calculation.
 * Immune to client wall-clock skew: computes initial remaining duration strictly from
 * (holdExpiresAt - serverNow), then subtracts elapsed local time since snapshot receipt.
 */
export function computeHoldRemainingMs(
  serverNowIso: string | null,
  holdExpiresAtIso: string | null,
  receivedAtMs: number,
  nowMs: number,
): number {
  if (!serverNowIso || !holdExpiresAtIso) return 0
  const serverNow = Date.parse(serverNowIso)
  const expiresAt = Date.parse(holdExpiresAtIso)
  if (!Number.isFinite(serverNow) || !Number.isFinite(expiresAt)) return 0
  const initialRemaining = expiresAt - serverNow
  if (initialRemaining <= 0) return 0
  const elapsed = Math.max(0, nowMs - receivedAtMs)
  return Math.max(0, initialRemaining - elapsed)
}

export function formatHoldCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export interface HoldCountdownState {
  remainingMs: number
  formatted: string
  expired: boolean
  warning: boolean
}

export function useHoldCountdown({
  active,
  serverNow,
  holdExpiresAt,
  snapshotKey,
  onExpire,
  onTabVisible,
}: {
  active: boolean
  serverNow: string | null
  holdExpiresAt: string | null
  snapshotKey: string
  onExpire: () => void
  onTabVisible: () => void
}): HoldCountdownState {
  const onExpireRef = useRef(onExpire)
  const onTabVisibleRef = useRef(onTabVisible)
  const expiredNotifiedKeyRef = useRef<string | null>(null)

  const [clock, setClock] = useState(() => {
    const now = Date.now()
    return { key: snapshotKey, receivedAt: now, now }
  })

  useEffect(() => {
    onExpireRef.current = onExpire
    onTabVisibleRef.current = onTabVisible
  }, [onExpire, onTabVisible])

  const effectiveReceivedAt =
    clock.key === snapshotKey ? clock.receivedAt : clock.now
  const remainingMs = active
    ? computeHoldRemainingMs(
        serverNow,
        holdExpiresAt,
        effectiveReceivedAt,
        clock.now,
      )
    : 0
  const expired = active && remainingMs <= 0

  useEffect(() => {
    if (!active || !serverNow || !holdExpiresAt) return
    const startedAt = Date.now()

    const checkExpiry = (now: number) => {
      const rem = computeHoldRemainingMs(
        serverNow,
        holdExpiresAt,
        startedAt,
        now,
      )
      if (rem <= 0 && expiredNotifiedKeyRef.current !== snapshotKey) {
        expiredNotifiedKeyRef.current = snapshotKey
        onExpireRef.current()
      }
    }

    // Immediate expiration check for snapshots that already arrived expired
    checkExpiry(startedAt)

    const interval = window.setInterval(() => {
      const now = Date.now()
      setClock({ key: snapshotKey, receivedAt: startedAt, now })
      checkExpiry(now)
    }, 1000)

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now()
        setClock({ key: snapshotKey, receivedAt: startedAt, now })
        onTabVisibleRef.current()
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [active, serverNow, holdExpiresAt, snapshotKey])

  return {
    remainingMs,
    formatted: formatHoldCountdown(remainingMs),
    expired,
    warning: active && !expired && remainingMs <= 120_000,
  }
}
