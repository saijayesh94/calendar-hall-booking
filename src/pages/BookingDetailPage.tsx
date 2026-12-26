import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { spacesLabel, type BookingStatus } from '../../shared/constants'
import type { BookingDetail, BookingSnapshot, HistoryAction, HistoryEntry, Payment, PaymentRecord } from '../../shared/types'
import { PhotoSection } from '../components/PhotoSection'
import { ChevronRight, PhoneIcon, PlusIcon } from '../components/icons'
import {
  MethodSwitch,
  PaymentSummary,
  StatusSwitch,
  digits,
  draftFrom,
  fieldsFrom,
  methodLabel,
  newPayment,
  paidTotal,
  paymentLabel,
  paymentsError,
  statusLabel,
  type PaymentDraft,
} from '../components/payments'
import { ErrorBox, Field, PageHeader, Sheet, Spinner, btnDanger, btnPrimary, btnSecondary, inputCls, useUi } from '../components/ui'
import { bookingColor } from '../lib/colors'
import { bookingTitle, dayCount, fmtDate, fmtDateTime, formatMoney, timeLabel, whenLabel } from '../lib/format'
import {
  useBooking,
  useBookingHistory,
  useDeleteBooking,
  useDeletePayment,
  useRestoreFromTrash,
  useRestoreVersion,
  useSavePayment,
  useSetStatus,
} from '../lib/queries'

export const ACTION_LABELS: Record<HistoryAction, string> = {
  created: 'Created',
  updated: 'Edited',
  deleted: 'Deleted',
  restored: 'Restored',
  status_changed: 'Status changed',
  payment_added: 'Payment added',
  payment_updated: 'Payment edited',
  payment_deleted: 'Payment deleted',
  photos_added: 'Photos added',
  photo_deleted: 'Photo deleted',
}

/** Payment and photo entries don't change the booking's details, so there is no version to restore. */
const isSideAction = (a: HistoryAction) => a.startsWith('payment_') || a.startsWith('photo')

/** e.g. "3 photos" */
export const photosLine = (n: number) => `${n} ${n === 1 ? 'photo' : 'photos'}`

const FIELD_LABELS: [string, (b: BookingSnapshot) => string][] = [
  ['Status', (b) => statusLabel(b.status)],
  ['Event', (b) => b.eventType],
  ['Name', (b) => b.customerName ?? '—'],
  ['Phone', (b) => b.phone ?? '—'],
  ['Start date', (b) => b.startDate],
  ['Start time', (b) => timeLabel(b.startSlot, b.startTime) ?? 'Full day'],
  ['End date', (b) => b.endDate],
  ['End time', (b) => timeLabel(b.endSlot, b.endTime) ?? 'Full day'],
  ['Space', (b) => spacesLabel(b.spaces)],
  ['Total amount', (b) => (b.amount != null ? formatMoney(b.amount) : '—')],
  ['Notes', (b) => b.notes ?? '—'],
]

/** Human-readable list of what changed between two versions of a booking. */
export function diffBookings(before: BookingSnapshot, after: BookingSnapshot) {
  const changes: { label: string; from: string; to: string }[] = []
  for (const [label, show] of FIELD_LABELS) {
    const from = show(before)
    const to = show(after)
    if (from !== to) changes.push({ label, from, to })
  }
  return changes
}

/** e.g. "₹15,000 · Cash · 26 Dec 2026" */
export const paymentLine = (p: PaymentRecord) => `${formatMoney(p.amount)} · ${methodLabel(p.method)} · ${fmtDate(p.paidOn, 'd MMM yyyy')}`

/** What changed in an edited payment, as from → to pairs. */
function diffPayments(before: PaymentRecord, after: PaymentRecord) {
  const show: [string, (p: PaymentRecord) => string][] = [
    ['Amount', (p) => formatMoney(p.amount)],
    ['Method', (p) => methodLabel(p.method)],
    ['Date', (p) => fmtDate(p.paidOn, 'd MMM yyyy')],
  ]
  return show.map(([label, f]) => ({ label, from: f(before), to: f(after) })).filter((c) => c.from !== c.to)
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 border-b border-slate-100 py-3 last:border-0">
      <dt className="w-24 shrink-0 text-sm text-slate-500">{label}</dt>
      <dd className="min-w-0 flex-1 break-words text-slate-900">{children}</dd>
    </div>
  )
}

function ChangeList({ changes }: { changes: { label: string; from: string; to: string }[] }) {
  if (!changes.length) return null
  return (
    <ul className="mt-2 space-y-1 text-sm">
      {changes.map((c) => (
        <li key={c.label} className="text-slate-700">
          <span className="text-slate-500">{c.label}:</span>{' '}
          {c.from === '—' ? <span className="text-slate-500">(empty)</span> : <span className="text-slate-500 line-through">{c.from}</span>}{' '}
          → {c.to === '—' ? '(empty)' : c.to}
        </li>
      ))}
    </ul>
  )
}

/** Payments card: summary, list, and a bottom sheet to add, edit or delete a payment. */
function PaymentCard({ booking }: { booking: BookingDetail }) {
  const { toast, confirm } = useUi()
  const savePayment = useSavePayment()
  const deletePayment = useDeletePayment()
  const [editing, setEditing] = useState<{ draft: PaymentDraft; original?: Payment } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const { payments, amount: total } = booking
  const readOnly = !!booking.deletedAt
  const busy = savePayment.isPending || deletePayment.isPending
  const others = editing ? payments.filter((p) => p.id !== editing.original?.id) : payments
  const balanceBefore = (total ?? 0) - paidTotal(others)
  const index = editing?.original ? payments.findIndex((p) => p.id === editing.original!.id) : payments.length

  const open = (original?: Payment) => {
    setError(null)
    setEditing({ draft: original ? draftFrom(original) : newPayment(), original })
  }
  const setDraft = (patch: Partial<PaymentDraft>) => setEditing((e) => e && { ...e, draft: { ...e.draft, ...patch } })

  const save = async () => {
    if (!editing) return
    const { draft, original } = editing
    const err = paymentsError(total ?? 0, [...others.map(draftFrom), draft])
    if (err) return setError(err)
    const data = fieldsFrom(draft)
    if (original && original.amount === data.amount && original.method === data.method && original.paidOn === data.paidOn) {
      setEditing(null) // nothing changed
      return
    }
    try {
      await savePayment.mutateAsync({ bookingId: booking.id, paymentId: original?.id, data })
      setEditing(null)
      toast(original ? 'Payment updated' : `${formatMoney(data.amount)} payment added`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the payment')
    }
  }

  const remove = async () => {
    const original = editing?.original
    if (!original) return
    const ok = await confirm({
      title: 'Delete this payment?',
      message: `${paymentLine(original)} will be removed.`,
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!ok) return
    try {
      await deletePayment.mutateAsync({ bookingId: booking.id, paymentId: original.id })
      setEditing(null)
      toast('Payment deleted')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the payment')
    }
  }

  return (
    <section className="mx-4 mb-4">
      <h2 className="mb-2 text-sm font-semibold tracking-wide text-slate-500 uppercase">Payment</h2>
      <div className="rounded-xl border border-slate-200 bg-white p-3">
        {total == null ? (
          <p className="text-sm text-slate-500">No total amount yet. Tap Edit to add one, then record payments here.</p>
        ) : (
          <>
            <PaymentSummary total={total} paid={booking.paid} />
            {payments.length > 0 && (
              <ul className="mt-3 divide-y divide-slate-100 border-t border-slate-100">
                {payments.map((p, i) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => open(p)}
                      className="flex w-full items-center gap-2 py-3 text-left active:bg-slate-50"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm text-slate-500">{paymentLabel(i)}</span>
                        <span className="block font-semibold text-slate-900">{formatMoney(p.amount)}</span>
                      </span>
                      <span className="text-right text-sm text-slate-600">
                        <span className={`block font-medium ${p.method ? '' : 'text-slate-400 italic'}`}>{methodLabel(p.method)}</span>
                        <span className="block text-slate-500">{fmtDate(p.paidOn, 'd MMM yyyy')}</span>
                      </span>
                      {!readOnly && <ChevronRight width={18} height={18} className="text-slate-400" />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!readOnly && booking.paid < total && (
              <button
                type="button"
                onClick={() => open()}
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 py-2.5 text-sm font-semibold text-indigo-600 active:bg-slate-50"
              >
                <PlusIcon width={18} height={18} /> {payments.length ? 'Add payment' : 'Add advance'}
              </button>
            )}
          </>
        )}
      </div>

      <Sheet open={!!editing} onClose={() => !busy && setEditing(null)}>
        {editing && (
          <div className="space-y-3 p-4">
            <h3 className="text-lg font-semibold text-slate-900">
              {editing.original ? `Edit ${paymentLabel(index).toLowerCase()}` : `Add ${paymentLabel(index).toLowerCase()}`}
            </h3>
            <Field label="Amount paid (₹)">
              <input
                className={inputCls}
                inputMode="numeric"
                value={editing.draft.amount}
                onChange={(e) => setDraft({ amount: digits(e.target.value) })}
                placeholder="e.g. 10000"
                autoFocus={!editing.original}
              />
            </Field>
            {total != null && <p className="text-sm text-slate-500">Balance before this payment: {formatMoney(balanceBefore)}</p>}
            <div>
              <span className="mb-1 block text-sm font-medium text-slate-700">Method</span>
              <MethodSwitch
                value={editing.draft.method}
                onChange={(m) => setDraft({ method: m })}
                allowNotRecorded={editing.original?.method === null}
              />
            </div>
            <Field label="Date">
              <input className={inputCls} type="date" value={editing.draft.paidOn} onChange={(e) => setDraft({ paidOn: e.target.value })} />
            </Field>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <div className={`grid gap-3 ${editing.original ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {editing.original && (
                <button type="button" className={btnDanger} onClick={remove} disabled={busy}>
                  Delete
                </button>
              )}
              <button type="button" className={btnPrimary} onClick={save} disabled={busy}>
                {savePayment.isPending ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        )}
      </Sheet>
    </section>
  )
}

export default function BookingDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { toast, confirm } = useUi()
  const query = useBooking(id)
  const history = useBookingHistory(id)
  const del = useDeleteBooking()
  const restoreTrash = useRestoreFromTrash()
  const restoreVersion = useRestoreVersion()
  const setStatus = useSetStatus()

  if (query.isPending) return <><PageHeader title="Booking" back /><Spinner /></>
  if (query.isError) return <><PageHeader title="Booking" back /><ErrorBox error={query.error} /></>
  const b = query.data
  const deleted = !!b.deletedAt

  const onDelete = async () => {
    const ok = await confirm({
      title: 'Delete this booking?',
      message: 'It will move to Trash. You can restore it from History → Trash.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!ok) return
    await del.mutateAsync(b.id)
    toast('Moved to Trash')
    navigate(-1)
  }

  const onStatus = async (status: BookingStatus) => {
    if (status === b.status || setStatus.isPending) return
    try {
      await setStatus.mutateAsync({ bookingId: b.id, status })
      toast(`Marked as ${statusLabel(status)}`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not change the status')
    }
  }

  const onRestoreVersion = async (h: HistoryEntry) => {
    const ok = await confirm({
      title: 'Restore this version?',
      message: `The booking details will go back to how they were on ${fmtDateTime(h.changedAt)}. Payments are not changed. The current version stays in history.`,
      confirmLabel: 'Restore',
    })
    if (!ok) return
    try {
      await restoreVersion.mutateAsync({ bookingId: b.id, historyId: h.id })
      toast('Version restored')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not restore this version')
    }
  }

  return (
    <div className="pb-24">
      <PageHeader
        title={bookingTitle(b)}
        back
        right={
          !deleted && (
            <Link to={`/bookings/${b.id}/edit`} className="rounded-lg px-3 py-1.5 font-semibold text-indigo-600 active:bg-indigo-50">
              Edit
            </Link>
          )
        }
      />

      {deleted && (
        <div className="m-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          This booking is in Trash.
          <button
            className={`${btnPrimary} mt-2 w-full`}
            disabled={restoreTrash.isPending}
            onClick={async () => {
              await restoreTrash.mutateAsync(b.id)
              toast('Booking restored')
            }}
          >
            Restore booking
          </button>
        </div>
      )}

      <div className="m-4 rounded-xl border border-slate-200 bg-white px-4">
        <dl>
          <div className="flex items-center gap-3 border-b border-slate-100 py-3">
            <dt className="w-24 shrink-0 text-sm text-slate-500">Status</dt>
            <dd className="min-w-0 flex-1">
              <StatusSwitch value={b.status} disabled={deleted || setStatus.isPending} onChange={onStatus} />
            </dd>
          </div>
          <Row label="Event">{b.eventType}</Row>
          {b.customerName && <Row label="Name">{b.customerName}</Row>}
          <Row label="When">
            {whenLabel(b)}
            {dayCount(b) > 1 && <span className="ml-1 text-sm text-slate-500">({dayCount(b)} days)</span>}
          </Row>
          <Row label="Space">
            <span className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: bookingColor(b.spaces) }} />
              {spacesLabel(b.spaces)}
            </span>
          </Row>
          {b.phone && <Row label="Phone">{b.phone}</Row>}
          {b.notes && <Row label="Notes"><span className="whitespace-pre-wrap">{b.notes}</span></Row>}
        </dl>
      </div>

      <PaymentCard booking={b} />

      <PhotoSection booking={b} />

      {!deleted && (
        <div className={`mx-4 grid gap-3 ${b.phone ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {b.phone && (
            <a href={`tel:${b.phone.replace(/[^\d+]/g, '')}`} className={btnSecondary}>
              <PhoneIcon width={18} height={18} /> Call
            </a>
          )}
          <button className={btnDanger} onClick={onDelete} disabled={del.isPending}>
            Delete
          </button>
        </div>
      )}

      <section className="mx-4 mt-6">
        <h2 className="mb-2 text-sm font-semibold tracking-wide text-slate-500 uppercase">Change history</h2>
        {history.isPending ? (
          <Spinner />
        ) : history.isError ? (
          <ErrorBox error={history.error} />
        ) : (
          <ol className="space-y-2">
            {history.data.map((h, i) => {
              const older = history.data[i + 1]
              const changes =
                older && (h.action === 'updated' || h.action === 'status_changed') ? diffBookings(older.snapshot, h.snapshot) : []
              return (
                <li key={h.id} className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-medium text-slate-900">
                      {ACTION_LABELS[h.action]}
                      {i === 0 && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">Current</span>}
                    </p>
                    <p className="text-xs text-slate-500">{fmtDateTime(h.changedAt)}</p>
                  </div>
                  {h.detail?.payment && h.action !== 'payment_updated' && (
                    <p className="mt-1 text-sm text-slate-700">{paymentLine(h.detail.payment)}</p>
                  )}
                  {h.detail?.payment && h.detail.before && <ChangeList changes={diffPayments(h.detail.before, h.detail.payment)} />}
                  {h.detail?.photos != null && <p className="mt-1 text-sm text-slate-700">{photosLine(h.detail.photos)}</p>}
                  <ChangeList changes={changes} />
                  {i > 0 && h.action !== 'deleted' && !isSideAction(h.action) && (
                    <button
                      className="mt-2 text-sm font-semibold text-indigo-600"
                      onClick={() => onRestoreVersion(h)}
                      disabled={restoreVersion.isPending}
                    >
                      Restore this version
                    </button>
                  )}
                </li>
              )
            })}
          </ol>
        )}
      </section>
    </div>
  )
}
