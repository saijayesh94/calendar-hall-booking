import { Hono } from 'hono'
import { z } from 'zod'
import type { AnalyticsDetail, AnalyticsSummary, CountRow, DueRow, MethodRow, MonthRow, Totals } from '../../shared/types'
import { db, type AppEnv, type Sql } from '../env'
import { SPACE_OPTION_SQL } from '../lib/bookings'
import { requireAuth } from '../middleware'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const MIN_DATE = '1900-01-01'
const MAX_DATE = '9999-12-31'

/** Each booking with how much has been paid on it so far. */
const WITH_PAID = `bookings b
  left join lateral (select coalesce(sum(bp.amount), 0)::int as paid from booking_payments bp where bp.booking_id = b.id) p on true`

// Rules:
// - Events, booked days, booked value and due count *confirmed* bookings, in the range the booking *starts* in.
//   Booked days count every calendar day inside the range that has at least one confirmed booking.
// - Pending bookings are counted separately (pendingEvents / pendingValue) and nowhere else.
// - Collected is money received in the range, by payment date, on any live booking (it is real money in hand).
function totalsQueries(sql: Sql, userId: string, from: string, to: string) {
  return [
    sql`select count(*) filter (where b.status = 'confirmed')::int as events,
               coalesce(sum(b.amount) filter (where b.status = 'confirmed'), 0)::float8 as booked,
               coalesce(sum(greatest(b.amount - p.paid, 0)) filter (where b.status = 'confirmed'), 0)::float8 as due,
               count(*) filter (where b.status = 'pending')::int as pending_events,
               coalesce(sum(b.amount) filter (where b.status = 'pending'), 0)::float8 as pending_value
        from ${sql.unsafe(WITH_PAID)}
        where b.user_id = ${userId} and b.deleted_at is null and b.start_date between ${from} and ${to}`,
    sql`select count(distinct d)::int as days
        from bookings b,
             generate_series(greatest(b.start_date, ${from}::date), least(b.end_date, ${to}::date), interval '1 day') d
        where b.user_id = ${userId} and b.deleted_at is null and b.status = 'confirmed'
          and b.end_date >= ${from} and b.start_date <= ${to}`,
    sql`select coalesce(sum(p.amount), 0)::float8 as collected
        from booking_payments p join bookings b on b.id = p.booking_id
        where p.user_id = ${userId} and b.deleted_at is null and p.paid_on between ${from} and ${to}`,
  ]
}

const toTotals = (sums: any[], days: any[], collected: any[]): Totals => ({
  events: sums[0].events,
  bookedDays: days[0].days,
  booked: sums[0].booked,
  due: sums[0].due,
  collected: collected[0].collected,
  pendingEvents: sums[0].pending_events,
  pendingValue: sums[0].pending_value,
})

const toRows = (rows: any[]): CountRow[] => rows.map((r) => ({ key: r.key, events: r.events, booked: r.booked }))

export const analyticsRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  /**
   * Lifetime / this year / this month cards, plus every confirmed booking that still owes money.
   * `today` comes from the phone so "this month" and "overdue" use local time.
   */
  .get('/summary', async (c) => {
    const today = date.parse(c.req.query('today') ?? new Date().toISOString().slice(0, 10))
    const [y, m] = today.split('-').map(Number)
    const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
    const sql = db(c.env)
    const userId = c.get('userId')
    const r = await sql.transaction([
      ...totalsQueries(sql, userId, MIN_DATE, MAX_DATE),
      ...totalsQueries(sql, userId, `${y}-01-01`, `${y}-12-31`),
      ...totalsQueries(sql, userId, `${y}-${String(m).padStart(2, '0')}-01`, monthEnd),
      sql`select b.id, b.customer_name as "customerName", b.event_type as "eventType",
                 b.start_date::text as "startDate", b.end_date::text as "endDate",
                 b.amount, p.paid, (b.amount - p.paid)::int as due, b.end_date < ${today}::date as overdue
          from ${sql.unsafe(WITH_PAID)}
          where b.user_id = ${userId} and b.deleted_at is null and b.status = 'confirmed' and b.amount > p.paid
          order by b.start_date, b.created_at`,
    ])
    const rows = r[9] as DueRow[]
    const summary: AnalyticsSummary = {
      lifetime: toTotals(r[0], r[1], r[2]),
      year: toTotals(r[3], r[4], r[5]),
      month: toTotals(r[6], r[7], r[8]),
      due: {
        total: rows.reduce((s, d) => s + d.due, 0),
        overdue: rows.filter((d) => d.overdue).reduce((s, d) => s + d.due, 0),
        rows,
      },
    }
    return c.json(summary)
  })

  .get('/', async (c) => {
    const from = date.optional().parse(c.req.query('from')) ?? MIN_DATE
    const to = date.optional().parse(c.req.query('to')) ?? MAX_DATE
    const sql = db(c.env)
    const userId = c.get('userId')
    const confirmedInRange = sql`user_id = ${userId} and deleted_at is null and status = 'confirmed'
                                 and start_date between ${from} and ${to}`
    const paymentsInRange = sql`p.user_id = ${userId} and b.deleted_at is null and p.paid_on between ${from} and ${to}`
    const r = await sql.transaction([
      ...totalsQueries(sql, userId, from, to),
      sql`select event_type as key, count(*)::int as events, coalesce(sum(amount), 0)::float8 as booked
          from bookings where ${confirmedInRange} group by event_type order by events desc, key`,
      sql`select ${sql.unsafe(SPACE_OPTION_SQL)} as key, count(*)::int as events, coalesce(sum(amount), 0)::float8 as booked
          from bookings where ${confirmedInRange} group by key order by events desc`,
      sql`select to_char(start_date, 'YYYY-MM') as key, count(*)::int as events, coalesce(sum(amount), 0)::float8 as booked
          from bookings where ${confirmedInRange} group by key order by key`,
      sql`select to_char(p.paid_on, 'YYYY-MM') as key, sum(p.amount)::float8 as collected
          from booking_payments p join bookings b on b.id = p.booking_id
          where ${paymentsInRange} group by key order by key`,
      sql`select coalesce(p.method, 'none') as key, sum(p.amount)::float8 as amount, count(*)::int as count
          from booking_payments p join bookings b on b.id = p.booking_id
          where ${paymentsInRange} group by key order by amount desc`,
    ])

    // One row per month that has either bookings or payments.
    const months = new Map<string, MonthRow>()
    for (const row of r[5] as any[]) months.set(row.key, { key: row.key, events: row.events, booked: row.booked, collected: 0 })
    for (const row of r[6] as any[]) {
      const m = months.get(row.key) ?? { key: row.key, events: 0, booked: 0, collected: 0 }
      m.collected = row.collected
      months.set(row.key, m)
    }

    const detail: AnalyticsDetail = {
      ...toTotals(r[0], r[1], r[2]),
      byType: toRows(r[3]),
      bySpace: toRows(r[4]),
      byMonth: [...months.values()].sort((a, b) => a.key.localeCompare(b.key)),
      byMethod: r[7] as MethodRow[],
    }
    return c.json(detail)
  })
