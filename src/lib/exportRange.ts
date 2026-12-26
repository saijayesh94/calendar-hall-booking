import { format, parseISO } from 'date-fns'
import { spacesLabel } from '../../shared/constants'
import type { Booking } from '../../shared/types'
import { api } from './api'
import { dayCount, timeLabel, todayISO } from './format'

// Row fills for bookings that still owe money. The "Payment" column also says Overdue / Due,
// so the meaning survives black-and-white printing.
const OVERDUE_FILL = '#F8D7DA' // light red: event is over, money still due
const DUE_FILL = '#FFF3CD' // light yellow: upcoming event, balance still to collect
const HEADER_FILL = '#E2E8F0'
const MONEY = '#,##0'
const DATE = 'dd mmm yyyy'

/** A YYYY-MM-DD string as an Excel date. UTC midnight, so Indian time can't shift it to the previous day. */
const excelDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}
const nice = (iso: string) => format(parseISO(iso), 'd MMM yyyy')

type Cell = { value?: string | number | Date | null; [k: string]: unknown } | null

/**
 * Builds and downloads the Excel file for one Analytics range: confirmed bookings that start in the range,
 * with a totals block on top and rows that still owe money highlighted. Returns how many bookings it holds.
 */
export async function exportRange(from: string, to: string): Promise<number> {
  const [{ default: writeExcelFile }, all] = await Promise.all([
    import('write-excel-file/browser'),
    api<Booking[]>('/bookings', { query: { from, to, limit: 5000 } }),
  ])
  // Same rule as the Analytics screen: confirmed only, counted in the range the booking starts in.
  const bookings = all.filter((b) => b.status === 'confirmed' && b.startDate >= from && b.startDate <= to)
  if (!bookings.length) return 0

  const today = todayISO()
  const rows = bookings.map((b) => {
    const balance = b.amount != null ? Math.max(b.amount - b.paid, 0) : 0
    const state = balance > 0 ? (b.endDate < today ? 'Overdue' : 'Due') : b.amount != null ? 'Paid' : ''
    return { b, balance, state }
  })
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0)
  const totals = {
    events: rows.length,
    days: sum((r) => dayCount(r.b)),
    total: sum((r) => r.b.amount ?? 0),
    paid: sum((r) => r.b.paid),
    due: sum((r) => r.balance),
    overdue: sum((r) => (r.state === 'Overdue' ? r.balance : 0)),
  }

  const headers = [
    'Start date', 'Start time', 'End date', 'End time', 'Days', 'Event', 'Customer', 'Phone', 'Space',
    'Total (₹)', 'Paid (₹)', 'Balance (₹)', 'Payment',
  ]
  const widths = [13, 11, 13, 11, 6, 22, 24, 14, 18, 12, 12, 12, 10]
  const span = headers.length

  const label = (value: string): Cell => ({ value, fontWeight: 'bold' })
  const money = (value: number): Cell => ({ value, format: MONEY })
  const pad = (row: Cell[]) => [...row, ...Array(span - row.length).fill(null)]

  const sheet: Cell[][] = [
    pad([{ value: `Hall bookings: ${nice(from)} to ${nice(to)}`, fontWeight: 'bold', fontSize: 14, columnSpan: span }]),
    pad([
      {
        value: `Confirmed bookings that start in this range. Exported ${format(new Date(), 'd MMM yyyy, h:mm a')}.`,
        columnSpan: span,
      },
    ]),
    pad([]),
    pad([label('Events'), { value: totals.events }]),
    pad([label('Days'), { value: totals.days }]),
    pad([label('Total (₹)'), money(totals.total)]),
    pad([label('Paid (₹)'), money(totals.paid)]),
    pad([label('Due (₹)'), money(totals.due)]),
    pad([label('Overdue (₹)'), money(totals.overdue)]),
    pad([]),
    pad([{ value: 'Overdue: event is over and money is still due', backgroundColor: OVERDUE_FILL, columnSpan: 4 }]),
    pad([{ value: 'Due: upcoming event with a balance still to collect', backgroundColor: DUE_FILL, columnSpan: 4 }]),
    pad([]),
    headers.map((h) => ({ value: h, fontWeight: 'bold', backgroundColor: HEADER_FILL })),
    ...rows.map(({ b, balance, state }) => {
      const fill = state === 'Overdue' ? OVERDUE_FILL : state === 'Due' ? DUE_FILL : undefined
      const cells: Cell[] = [
        { value: excelDate(b.startDate), type: Date, format: DATE },
        { value: timeLabel(b.startSlot, b.startTime) ?? 'Full day' },
        { value: excelDate(b.endDate), type: Date, format: DATE },
        { value: timeLabel(b.endSlot, b.endTime) ?? 'Full day' },
        { value: dayCount(b) },
        { value: b.eventType },
        { value: b.customerName ?? '' },
        { value: b.phone ?? '' },
        { value: spacesLabel(b.spaces) },
        b.amount != null ? money(b.amount) : { value: '' },
        b.amount != null || b.paid ? money(b.paid) : { value: '' },
        b.amount != null ? money(balance) : { value: '' },
        state === 'Overdue' ? { value: state, fontWeight: 'bold' } : { value: state },
      ]
      return fill ? cells.map((c) => ({ ...c, backgroundColor: fill })) : cells
    }),
  ]

  const blob = await writeExcelFile(sheet as never, { columns: widths.map((width) => ({ width })) }).toBlob()
  await saveFile(blob, `hall-bookings_${from}_to_${to}.xlsx`)
  return bookings.length
}

/**
 * Downloads the file. An iPhone home-screen app can't download a file directly,
 * so there it opens the share sheet instead (Save to Files, WhatsApp, etc.).
 */
async function saveFile(blob: Blob, name: string) {
  const file = new File([blob], name, { type: blob.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const iosApp = /iPhone|iPad|iPod/.test(navigator.userAgent) && window.matchMedia('(display-mode: standalone)').matches
  if (iosApp && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name })
      return
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return // the user closed the share sheet
    }
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
