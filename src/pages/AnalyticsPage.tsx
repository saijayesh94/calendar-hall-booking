import { addMonths, endOfMonth, format, parse } from 'date-fns'
import { useState } from 'react'
import { Link } from 'react-router'
import { spaceOptionLabel, type SpaceOptionId } from '../../shared/constants'
import type { AnalyticsSummary, CountRow, DueRow, MethodRow, MonthRow, Totals } from '../../shared/types'
import { DownloadIcon, WarningIcon } from '../components/icons'
import { ErrorBox, Field, PageHeader, Spinner, btnSecondary, inputCls, useUi } from '../components/ui'
import { exportRange } from '../lib/exportRange'
import { SPACE_COLORS } from '../lib/colors'
import { bookingTitle, fmtDate, formatMoney, todayISO, toISODate } from '../lib/format'
import { useAnalytics, useAnalyticsSummary } from '../lib/queries'

// Series colours: categorical slots 1 and 2 of the app palette (validated for colour-blind separation).
// Every use also carries a text label or legend, so colour is never the only cue.
const SERIES_1 = '#2a78d6' // blue: booked / cash / default bars
const SERIES_2 = '#eb6834' // orange: collected / UPI
const NEUTRAL = '#94a3b8' // gray: "Not recorded" (unknown, so de-emphasised)
const TRACK = '#dbeafe' // lighter step of the blue ramp, for meter tracks
const CRITICAL = '#dc3c3d' // status colour, always paired with an icon and the word "Overdue"

type Metric = 'events' | 'booked'
type Mode = 'dates' | 'months' | 'years'

const METHOD_META: Record<MethodRow['key'], { label: string; color: string }> = {
  cash: { label: 'Cash', color: SERIES_1 },
  upi: { label: 'UPI', color: SERIES_2 },
  none: { label: 'Not recorded', color: NEUTRAL },
}
const METHOD_ORDER: MethodRow['key'][] = ['cash', 'upi', 'none'] // fixed, so colours follow the method, not its rank

function Stat({ label, value, small }: { label: string; value: string | number; small?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={`font-semibold text-slate-900 ${small ? 'pt-0.5 text-base' : 'text-2xl'}`}>{value}</dd>
    </div>
  )
}

function TotalsGrid({ t }: { t: Totals }) {
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-2 text-center">
        <Stat label="Events" value={t.events} />
        <Stat label="Booked days" value={t.bookedDays} />
      </dl>
      <dl className="grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 text-center">
        <Stat label="Booked" value={formatMoney(t.booked)} small />
        <Stat label="Collected" value={formatMoney(t.collected)} small />
        <Stat label="Due" value={formatMoney(t.due)} small />
      </dl>
      {t.pendingEvents > 0 && (
        <p className="rounded-lg bg-amber-50 px-2 py-1.5 text-center text-sm text-amber-900">
          Pending: {t.pendingEvents} {t.pendingEvents === 1 ? 'booking' : 'bookings'}
          {t.pendingValue > 0 && <> · {formatMoney(t.pendingValue)}</>} (not counted above)
        </p>
      )}
    </div>
  )
}

function SummaryCard({ title, t }: { title: string; t?: Totals }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <h3 className="mb-2 text-sm font-semibold text-slate-700">{title}</h3>
      {t ? <TotalsGrid t={t} /> : <div className="h-28 animate-pulse rounded-lg bg-slate-100" />}
    </div>
  )
}

/** One row of the money-due list: name, date, a meter of paid vs total, and the amount still due. */
function DueItem({ d }: { d: DueRow }) {
  const paidShare = d.amount > 0 ? Math.min(d.paid / d.amount, 1) : 0
  return (
    <li>
      <Link to={`/bookings/${d.id}`} className="block py-2.5 active:bg-slate-50">
        <div className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate font-medium text-slate-900">{bookingTitle(d)}</span>
          <span className="shrink-0 font-semibold text-slate-900">{formatMoney(d.due)}</span>
        </div>
        <div className="flex items-center justify-between gap-2 text-sm text-slate-500">
          <span className="truncate">
            {fmtDate(d.startDate, 'd MMM yyyy')} · {d.eventType}
          </span>
          {d.overdue && (
            <span className="flex shrink-0 items-center gap-1 font-semibold" style={{ color: CRITICAL }}>
              <WarningIcon width={14} height={14} /> Overdue
            </span>
          )}
        </div>
        <div
          className="mt-1.5 h-1 rounded-full"
          style={{ background: TRACK }}
          role="img"
          aria-label={`${formatMoney(d.paid)} paid of ${formatMoney(d.amount)}`}
          title={`${formatMoney(d.paid)} paid of ${formatMoney(d.amount)}`}
        >
          {paidShare > 0 && <div className="h-1 rounded-full" style={{ width: `${paidShare * 100}%`, background: SERIES_1 }} />}
        </div>
      </Link>
    </li>
  )
}

function MoneyDueCard({ due }: { due?: AnalyticsSummary['due'] }) {
  const [showAll, setShowAll] = useState(false)
  if (!due) return <div className="h-40 animate-pulse rounded-xl bg-slate-100" />
  const rows = showAll ? due.rows : due.rows.slice(0, 5)
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-3">
      <h2 className="text-sm font-semibold text-slate-700">Money due</h2>
      <p className="mt-1 text-5xl font-semibold text-slate-900">{formatMoney(due.total)}</p>
      <p className="mt-1 text-sm text-slate-500">
        {due.rows.length ? `From ${due.rows.length} confirmed ${due.rows.length === 1 ? 'booking' : 'bookings'}` : 'Every confirmed booking is fully paid.'}
      </p>
      {due.overdue > 0 && (
        <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold" style={{ color: CRITICAL }}>
          <WarningIcon width={16} height={16} /> {formatMoney(due.overdue)} overdue (events already over)
        </p>
      )}
      {due.rows.length > 0 && (
        <>
          <ul className="mt-2 divide-y divide-slate-100 border-t border-slate-100">
            {rows.map((d) => (
              <DueItem key={d.id} d={d} />
            ))}
          </ul>
          {due.rows.length > 5 && (
            <button className="mt-1 w-full py-2 text-sm font-semibold text-indigo-600" onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Show less' : `Show all ${due.rows.length}`}
            </button>
          )}
        </>
      )}
    </section>
  )
}

/** Single-measure horizontal bars with the value at the tip; the other measure is in the tooltip. */
function BarList({ rows, metric, colorFor, labelFor }: {
  rows: CountRow[]
  metric: Metric
  colorFor?: (key: string) => string
  labelFor?: (key: string) => string
}) {
  if (!rows.length) return <p className="py-3 text-sm text-slate-500">No confirmed bookings in this range.</p>
  const max = Math.max(...rows.map((r) => r[metric]), 1)
  const show = (r: CountRow) => (metric === 'events' ? String(r.events) : formatMoney(r.booked))
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => {
        const label = labelFor ? labelFor(r.key) : r.key
        return (
          <li key={r.key} title={`${label}: ${r.events} ${r.events === 1 ? 'event' : 'events'} · ${formatMoney(r.booked)} booked`}>
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="truncate text-slate-700">{label}</span>
              <b className="shrink-0 font-semibold text-slate-900">{show(r)}</b>
            </div>
            <div className="mt-1 h-2">
              {r[metric] > 0 && (
                <div className="h-2 rounded-r" style={{ width: `${(r[metric] / max) * 100}%`, background: colorFor?.(r.key) ?? SERIES_1 }} />
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function Legend({ items }: { items: [string, string][] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
      {items.map(([label, color]) => (
        <span key={label} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
          {label}
        </span>
      ))}
    </div>
  )
}

/** Booked vs collected per month: two bars per month on one shared scale. */
function MonthBars({ rows }: { rows: MonthRow[] }) {
  const max = Math.max(...rows.flatMap((r) => [r.booked, r.collected]), 1)
  const bar = (value: number, color: string, what: string, month: string) => (
    <div className="flex items-center gap-2" title={`${month} · ${what}: ${formatMoney(value)}`}>
      <div className="h-2 flex-1">
        {value > 0 && <div className="h-2 rounded-r" style={{ width: `${(value / max) * 100}%`, background: color }} />}
      </div>
      <span className="w-20 shrink-0 text-right text-xs text-slate-700">{value ? formatMoney(value) : '—'}</span>
    </div>
  )
  return (
    <ul className="space-y-3">
      {rows.map((r) => {
        const month = format(parse(r.key, 'yyyy-MM', new Date()), 'MMM yyyy')
        return (
          <li key={r.key}>
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-slate-700">{month}</span>
              <span className="text-xs text-slate-500">
                {r.events} {r.events === 1 ? 'event' : 'events'}
              </span>
            </div>
            <div className="mt-1 space-y-0.5">
              {bar(r.booked, SERIES_1, 'Booked', month)}
              {bar(r.collected, SERIES_2, 'Collected', month)}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** Collected money split by Cash / UPI / Not recorded: a thin segmented bar above a list that carries the figures. */
function MethodSplit({ rows }: { rows: MethodRow[] }) {
  const byKey = new Map(rows.map((r) => [r.key, r]))
  const parts = METHOD_ORDER.map((k) => byKey.get(k)).filter((r): r is MethodRow => !!r && r.amount > 0)
  const total = parts.reduce((s, r) => s + r.amount, 0)
  if (!total) return <p className="py-1 text-sm text-slate-500">No payments received in this range.</p>
  return (
    <div>
      <div className="flex h-2 gap-0.5" role="img" aria-label={parts.map((p) => `${METHOD_META[p.key].label} ${formatMoney(p.amount)}`).join(', ')}>
        {parts.map((p) => (
          <div
            key={p.key}
            className="h-2 first:rounded-l-full last:rounded-r-full"
            style={{ flexGrow: p.amount, background: METHOD_META[p.key].color }}
            title={`${METHOD_META[p.key].label}: ${formatMoney(p.amount)} (${Math.round((p.amount / total) * 100)}%)`}
          />
        ))}
      </div>
      <ul className="mt-2 space-y-1.5">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center justify-between gap-2 text-sm">
            <span className="flex items-center gap-2 text-slate-700">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: METHOD_META[p.key].color }} />
              {METHOD_META[p.key].label}
              <span className="text-slate-500">
                · {p.count} {p.count === 1 ? 'payment' : 'payments'}
              </span>
            </span>
            <b className="font-semibold text-slate-900">{formatMoney(p.amount)}</b>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Adds empty months so gaps in the range show up as zero rather than disappearing. */
function fillMonths(rows: MonthRow[], from: string, to: string) {
  const start = parse(from.slice(0, 7), 'yyyy-MM', new Date())
  const end = parse(to.slice(0, 7), 'yyyy-MM', new Date())
  const byKey = new Map(rows.map((r) => [r.key, r]))
  const out: MonthRow[] = []
  for (let m = start, n = 0; m <= end && n < 120; m = addMonths(m, 1), n++) {
    const key = format(m, 'yyyy-MM')
    out.push(byKey.get(key) ?? { key, events: 0, booked: 0, collected: 0 })
  }
  return out
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="grid rounded-xl bg-slate-100 p-1" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map(([id, label]) => (
        <button
          key={id}
          onClick={() => onChange(id)}
          className={`rounded-lg py-1.5 text-sm font-medium ${value === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

export default function AnalyticsPage() {
  const today = todayISO()
  const year = Number(today.slice(0, 4))
  const summary = useAnalyticsSummary(today)

  const [mode, setMode] = useState<Mode>('months')
  const [dates, setDates] = useState({ from: `${year}-01-01`, to: today })
  const [months, setMonths] = useState({ from: `${year}-01`, to: today.slice(0, 7) })
  const [years, setYears] = useState({ from: year, to: year })
  const [metric, setMetric] = useState<Metric>('events')

  const range =
    mode === 'dates'
      ? dates
      : mode === 'months'
        ? { from: `${months.from}-01`, to: months.to ? toISODate(endOfMonth(parse(months.to, 'yyyy-MM', new Date()))) : '' }
        : { from: `${years.from}-01-01`, to: `${years.to}-12-31` }
  const validRange = !!range.from && !!range.to && range.to >= range.from
  const detail = useAnalytics(range.from, range.to)

  const yearOptions = Array.from({ length: 14 }, (_, i) => year - 10 + i)

  const { toast } = useUi()
  const [exporting, setExporting] = useState(false)
  const onExport = async () => {
    setExporting(true)
    try {
      const n = await exportRange(range.from, range.to)
      toast(n ? `Exported ${n} ${n === 1 ? 'booking' : 'bookings'}` : 'No confirmed bookings in this range')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not export')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="pb-24">
      <PageHeader title="Analytics" />
      {summary.isError && <ErrorBox error={summary.error} />}
      <div className="space-y-2 p-4">
        <MoneyDueCard due={summary.data?.due} />
        <SummaryCard title="Lifetime" t={summary.data?.lifetime} />
        <SummaryCard title={`This year (${year})`} t={summary.data?.year} />
        <SummaryCard title={`This month (${format(new Date(), 'MMMM')})`} t={summary.data?.month} />
      </div>

      <section className="mx-4 rounded-xl border border-slate-200 bg-white p-3">
        <h2 className="mb-3 font-semibold text-slate-900">Custom range</h2>
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            ['dates', 'Dates'],
            ['months', 'Months'],
            ['years', 'Years'],
          ]}
        />
        <div className="mt-3 grid grid-cols-2 gap-2">
          {mode === 'dates' && (
            <>
              <Field label="From">
                <input className={inputCls} type="date" value={dates.from} onChange={(e) => setDates({ ...dates, from: e.target.value })} />
              </Field>
              <Field label="To">
                <input className={inputCls} type="date" value={dates.to} min={dates.from} onChange={(e) => setDates({ ...dates, to: e.target.value })} />
              </Field>
            </>
          )}
          {mode === 'months' && (
            <>
              <Field label="From">
                <input className={inputCls} type="month" value={months.from} onChange={(e) => setMonths({ ...months, from: e.target.value })} />
              </Field>
              <Field label="To">
                <input className={inputCls} type="month" value={months.to} min={months.from} onChange={(e) => setMonths({ ...months, to: e.target.value })} />
              </Field>
            </>
          )}
          {mode === 'years' && (
            <>
              <Field label="From">
                <select className={inputCls} value={years.from} onChange={(e) => setYears({ ...years, from: Number(e.target.value) })}>
                  {yearOptions.map((y) => (
                    <option key={y}>{y}</option>
                  ))}
                </select>
              </Field>
              <Field label="To">
                <select className={inputCls} value={years.to} onChange={(e) => setYears({ ...years, to: Number(e.target.value) })}>
                  {yearOptions.map((y) => (
                    <option key={y}>{y}</option>
                  ))}
                </select>
              </Field>
            </>
          )}
        </div>

        <button type="button" className={`${btnSecondary} mt-3 w-full`} onClick={onExport} disabled={!validRange || exporting}>
          <DownloadIcon width={18} height={18} /> {exporting ? 'Preparing…' : 'Export this range to Excel'}
        </button>

        {!validRange ? (
          <p className="mt-4 text-sm text-red-600">"To" must be the same as or after "From".</p>
        ) : detail.isError ? (
          <ErrorBox error={detail.error} />
        ) : !detail.data ? (
          <Spinner />
        ) : (
          <div className={`mt-4 space-y-6 ${detail.isFetching ? 'opacity-60' : ''}`}>
            <TotalsGrid t={detail.data} />

            <div>
              <h3 className="mb-2 text-sm font-semibold text-slate-700">Money collected, by method</h3>
              <MethodSplit rows={detail.data.byMethod} />
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold text-slate-700">By month</h3>
              <div className="mb-2">
                <Legend
                  items={[
                    ['Booked (event month)', SERIES_1],
                    ['Collected (payment month)', SERIES_2],
                  ]}
                />
              </div>
              <MonthBars rows={fillMonths(detail.data.byMonth, range.from, range.to)} />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-slate-600">Bars below show</span>
              <div className="w-48">
                <Segmented
                  value={metric}
                  onChange={setMetric}
                  options={[
                    ['events', 'Events'],
                    ['booked', 'Booked ₹'],
                  ]}
                />
              </div>
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold text-slate-700">By event type</h3>
              <BarList rows={detail.data.byType} metric={metric} />
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold text-slate-700">By space</h3>
              <BarList
                rows={detail.data.bySpace}
                metric={metric}
                labelFor={spaceOptionLabel}
                colorFor={(k) => SPACE_COLORS[k as SpaceOptionId] ?? SERIES_1}
              />
            </div>
            <div className="space-y-1 text-xs text-slate-500">
              <p>Counts confirmed bookings only. Pending bookings are shown separately and not added in.</p>
              <p>
                Events, booked days, Booked and Due count in the month the event starts. Collected counts in the month the
                money was received, whatever the booking's status. A 2-day marriage is 1 event and 2 booked days.
              </p>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
