import type { BookingStatus, PaymentMethod } from '../../shared/constants'
import type { Payment, PaymentFields } from '../../shared/types'
import { formatMoney, todayISO } from '../lib/format'

// Shared by the new-booking form and the booking details screen, so both behave the same.

/** A payment while it is being typed: amount is the raw digits the user entered. */
export interface PaymentDraft {
  key: number
  id?: number // set for payments already saved
  amount: string
  method: PaymentMethod | null // null = "Not recorded" (only on old payments)
  paidOn: string // YYYY-MM-DD
}

export const STATUS_OPTIONS: { id: BookingStatus; label: string }[] = [
  { id: 'confirmed', label: 'Confirmed' },
  { id: 'pending', label: 'Pending' },
]
export const statusLabel = (s: BookingStatus) => STATUS_OPTIONS.find((o) => o.id === s)?.label ?? s

const METHOD_OPTIONS: { id: PaymentMethod | null; label: string }[] = [
  { id: 'cash', label: 'Cash' },
  { id: 'upi', label: 'UPI' },
  { id: null, label: 'Not recorded' },
]
export const methodLabel = (m: PaymentMethod | null) => METHOD_OPTIONS.find((o) => o.id === m)!.label

let lastKey = 0
export const newPayment = (): PaymentDraft => ({ key: ++lastKey, amount: '', method: 'cash', paidOn: todayISO() })
export const draftFrom = (p: Payment): PaymentDraft => ({ key: ++lastKey, id: p.id, amount: String(p.amount), method: p.method, paidOn: p.paidOn })
export const fieldsFrom = (d: PaymentDraft): PaymentFields => ({ amount: Number(digits(d.amount)), method: d.method, paidOn: d.paidOn })

export const digits = (v: string) => v.replace(/[^\d]/g, '')
export const paidTotal = (payments: { amount: string | number }[]) =>
  payments.reduce((sum, p) => sum + Number(digits(String(p.amount)) || 0), 0)
/** The first payment is the advance; the rest are numbered. */
export const paymentLabel = (index: number) => (index === 0 ? 'Advance' : `Payment ${index + 1}`)

/** The rule both screens enforce: every payment is complete and together they never exceed the total. */
export function paymentsError(total: number, payments: PaymentDraft[]): string | null {
  if (payments.some((p) => !Number(digits(p.amount)))) return 'Enter an amount for each payment, or remove it'
  if (payments.some((p) => !p.paidOn)) return 'Pick a date for each payment'
  if (payments.length && !total) return 'Enter the total amount before adding payments'
  const paid = paidTotal(payments)
  if (paid > total) return `Payments (${formatMoney(paid)}) are more than the total (${formatMoney(total)})`
  return null
}

export function StatusSwitch({ value, onChange, disabled }: { value: BookingStatus; onChange: (s: BookingStatus) => void; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label="Status" className="grid grid-cols-2 gap-2">
      {STATUS_OPTIONS.map((s) => {
        const on = value === s.id
        const tone = s.id === 'confirmed' ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-amber-500 bg-amber-500 text-white'
        return (
          <button
            type="button"
            role="radio"
            key={s.id}
            aria-checked={on}
            disabled={disabled}
            onClick={() => onChange(s.id)}
            className={`rounded-xl border px-3 py-2.5 text-sm font-semibold disabled:opacity-60 ${on ? tone : 'border-slate-300 bg-white text-slate-700'}`}
          >
            {s.label}
          </button>
        )
      })}
    </div>
  )
}

/** Cash / UPI. "Not recorded" is offered only for an old payment that is still not recorded, so it can be fixed later. */
export function MethodSwitch({
  value,
  onChange,
  allowNotRecorded = false,
}: {
  value: PaymentMethod | null
  onChange: (m: PaymentMethod | null) => void
  allowNotRecorded?: boolean
}) {
  const options = allowNotRecorded ? METHOD_OPTIONS : METHOD_OPTIONS.filter((o) => o.id)
  return (
    <div
      role="radiogroup"
      aria-label="Payment method"
      className={`grid gap-1 rounded-xl border border-slate-300 bg-white p-1 ${allowNotRecorded ? 'grid-cols-3' : 'grid-cols-2'}`}
    >
      {options.map((m) => {
        const on = value === m.id
        return (
          <button
            type="button"
            role="radio"
            key={m.id ?? 'none'}
            aria-checked={on}
            onClick={() => onChange(m.id)}
            className={`rounded-lg py-1.5 text-sm font-semibold ${on ? 'bg-slate-800 text-white' : 'text-slate-600'}`}
          >
            {m.label}
          </button>
        )
      })}
    </div>
  )
}

export function PaymentSummary({ total, paid }: { total: number; paid: number }) {
  const balance = total - paid
  const tone = balance < 0 ? 'red' : balance === 0 ? 'emerald' : 'amber'
  const box = { red: 'bg-red-50', emerald: 'bg-emerald-50', amber: 'bg-amber-50' }[tone]
  const text = { red: 'text-red-700', emerald: 'text-emerald-700', amber: 'text-amber-700' }[tone]
  return (
    <div className="grid grid-cols-3 gap-2 text-center">
      <div className="rounded-xl bg-slate-50 p-2">
        <p className="text-xs text-slate-500">Total</p>
        <p className="font-semibold text-slate-900">{formatMoney(total)}</p>
      </div>
      <div className="rounded-xl bg-slate-50 p-2">
        <p className="text-xs text-slate-500">Paid</p>
        <p className="font-semibold text-emerald-700">{formatMoney(paid)}</p>
      </div>
      <div className={`rounded-xl p-2 ${box}`}>
        <p className="text-xs text-slate-500">Balance</p>
        <p className={`font-semibold ${text}`}>{balance === 0 ? 'Fully paid' : formatMoney(balance)}</p>
      </div>
    </div>
  )
}
