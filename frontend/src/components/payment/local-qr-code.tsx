import { useMemo } from 'react'
import { encode } from 'uqr'

interface LocalQrCodeProps {
  /** Exact QR payload returned by the backend. Never constructed client-side. */
  payload: string
  /** Accessible description announced to screen readers. */
  label: string
  size?: number
}

/**
 * Pure local ISO/IEC 18004 QR renderer using uqr (zero external network calls).
 * Always enforces a high-contrast white quiet zone even when Dark Mode is active.
 */
export function LocalQrCode({ payload, label, size = 208 }: LocalQrCodeProps) {
  const { modules, moduleCount } = useMemo(() => {
    const result = encode(payload, { ecc: 'M', border: 2 })
    return {
      modules: result.data,
      moduleCount: result.size,
    }
  }, [payload])

  const pathData = useMemo(() => {
    const parts: string[] = []
    for (let y = 0; y < moduleCount; y += 1) {
      const row = modules[y]
      if (!row) continue
      for (let x = 0; x < moduleCount; x += 1) {
        if (row[x]) {
          parts.push(`M${x},${y}h1v1h-1z`)
        }
      }
    }
    return parts.join('')
  }, [modules, moduleCount])

  return (
    <div
      data-testid="payment-qr-surface"
      className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white p-3 shadow-xs"
    >
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${moduleCount} ${moduleCount}`}
        width={size}
        height={size}
        shapeRendering="crispEdges"
        className="block h-auto w-full max-w-[208px]"
      >
        <rect width={moduleCount} height={moduleCount} fill="#ffffff" />
        <path d={pathData} fill="#000000" />
      </svg>
    </div>
  )
}
