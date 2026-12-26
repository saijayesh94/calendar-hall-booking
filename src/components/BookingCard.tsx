import { Link } from 'react-router'
import { spacesLabel } from '../../shared/constants'
import type { Booking } from '../../shared/types'
import { bookingColor } from '../lib/colors'
import { CameraIcon } from './icons'
import { bookingTitle, formatMoney, whenLabel } from '../lib/format'

export function BookingCard({ booking: b, to }: { booking: Booking; to?: string }) {
  const showType = !!b.customerName
  return (
    <Link
      to={to ?? `/bookings/${b.id}`}
      className="flex items-stretch gap-3 rounded-xl border border-slate-200 bg-white p-3 active:bg-slate-50"
    >
      <span className="w-1 shrink-0 rounded-full" style={{ background: bookingColor(b.spaces) }} />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <p className="flex min-w-0 items-center gap-2 font-semibold text-slate-900">
            <span className="truncate">{bookingTitle(b)}</span>
            {b.status === 'pending' && (
              <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">Pending</span>
            )}
          </p>
          {b.amount != null && <p className="shrink-0 font-medium text-slate-700">{formatMoney(b.amount)}</p>}
        </div>
        {b.amount != null && b.amount > b.paid && (
          <p className="text-sm font-medium text-amber-700">{formatMoney(b.amount - b.paid)} due</p>
        )}
        <p className="truncate text-sm text-slate-600">
          {showType && <>{b.eventType} · </>}
          {spacesLabel(b.spaces)}
        </p>
        <p className="flex items-center justify-between gap-2 text-sm text-slate-500">
          <span>{whenLabel(b)}</span>
          {b.photoCount > 0 && (
            <span className="flex shrink-0 items-center gap-1" aria-label={`${b.photoCount} photos`}>
              <CameraIcon width={14} height={14} /> {b.photoCount}
            </span>
          )}
        </p>
      </div>
    </Link>
  )
}
