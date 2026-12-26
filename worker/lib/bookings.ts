import type { BookingDetail, BookingSnapshot, Payment } from '../../shared/types'
import { HttpError, type Sql } from '../env'

/**
 * Booking columns as the API returns them (camelCase, dates as plain YYYY-MM-DD strings).
 * Must be selected `from bookings` (paid is summed from that row's payments).
 */
export const BOOKING_COLS = `
  id, event_type as "eventType", customer_name as "customerName", phone,
  start_date::text as "startDate", start_slot as "startSlot", to_char(start_time, 'HH24:MI') as "startTime",
  end_date::text as "endDate", end_slot as "endSlot", to_char(end_time, 'HH24:MI') as "endTime",
  spaces, amount, notes, status,
  (select coalesce(sum(bp.amount), 0)::int from booking_payments bp where bp.booking_id = bookings.id) as paid,
  created_at as "createdAt", updated_at as "updatedAt", deleted_at as "deletedAt"`

export const cols = (sql: Sql) => sql.unsafe(BOOKING_COLS)

export const PAYMENT_COLS = `id::int as id, amount, method, paid_on::text as "paidOn"`

/** SQL version of spaceOptionFor() in shared/constants.ts. */
export const SPACE_OPTION_SQL = `case
  when 'rooms' = any(spaces) and ('main' = any(spaces) or 'dining' = any(spaces)) then 'full'
  when 'main' = any(spaces) then 'halls'
  when 'dining' = any(spaces) then 'dining'
  else 'rooms' end`

/** One booking with its payments, oldest payment first. */
export async function loadBooking(sql: Sql, id: string, userId: string): Promise<BookingDetail> {
  const [[row], payments] = await Promise.all([
    sql`select ${cols(sql)} from bookings where id = ${id} and user_id = ${userId}`,
    sql`select ${sql.unsafe(PAYMENT_COLS)} from booking_payments
        where booking_id = ${id} and user_id = ${userId} order by paid_on, id`,
  ])
  if (!row) throw new HttpError(404, 'Booking not found')
  return { ...(row as BookingDetail), payments: payments as Payment[] }
}

/** booking_history.snapshot holds to_jsonb(bookings row); convert it to the API shape. */
export function snapshotToBooking(j: Record<string, any>): BookingSnapshot {
  return {
    id: j.id,
    eventType: j.event_type,
    customerName: j.customer_name,
    phone: j.phone,
    startDate: j.start_date,
    startSlot: j.start_slot,
    startTime: j.start_time?.slice(0, 5) ?? null,
    endDate: j.end_date,
    endSlot: j.end_slot,
    endTime: j.end_time?.slice(0, 5) ?? null,
    spaces: j.spaces,
    amount: j.amount,
    notes: j.notes,
    status: j.status ?? 'confirmed', // snapshots from before statuses existed
    createdAt: j.created_at,
    updatedAt: j.updated_at,
    deletedAt: j.deleted_at,
  }
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
export const money = (n: number) => inr.format(n)
