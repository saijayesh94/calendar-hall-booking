import { z } from 'zod'
import {
  BOOKING_STATUSES,
  PAYMENT_METHODS,
  SLOT_IDS,
  SPACE_IDS,
  type BookingStatus,
  type PaymentMethod,
  type SlotId,
  type SpaceId,
} from './constants'

export interface User {
  id: string
  name: string
  email: string
}

export interface AuthResponse {
  accessToken: string
  user: User
}

export interface Booking {
  id: string
  eventType: string
  customerName: string | null
  phone: string | null
  startDate: string // YYYY-MM-DD
  startSlot: SlotId
  startTime: string | null // HH:MM
  endDate: string
  endSlot: SlotId
  endTime: string | null
  spaces: SpaceId[]
  amount: number | null // the total price
  notes: string | null
  status: BookingStatus
  paid: number // sum of all payments
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export interface Payment {
  id: number
  amount: number
  method: PaymentMethod | null // null = "Not recorded"
  paidOn: string // YYYY-MM-DD
}

/** One booking with its payments (GET /bookings/:id and every booking write). */
export interface BookingDetail extends Booking {
  payments: Payment[]
}

/** What the edit form saves: status and payments are changed on the details screen instead. */
export type BookingFields = Omit<Booking, 'id' | 'createdAt' | 'updatedAt' | 'deletedAt' | 'status' | 'paid'>

export type PaymentFields = Omit<Payment, 'id'>

/** What the new-booking form saves. */
export interface NewBookingFields extends BookingFields {
  status: BookingStatus
  payments: PaymentFields[]
}

/** A payment as recorded in a history entry. */
export interface PaymentRecord {
  amount: number
  method: PaymentMethod | null
  paidOn: string
}

export interface PaymentAllRow extends Payment {
  bookingId: string
}

export type HistoryAction =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'restored'
  | 'status_changed'
  | 'payment_added'
  | 'payment_updated'
  | 'payment_deleted'

/** The booking as it was saved in history (paid is not part of the snapshot). */
export type BookingSnapshot = Omit<Booking, 'paid'>

export interface HistoryEntry {
  id: number
  bookingId: string
  action: HistoryAction
  changedAt: string
  snapshot: BookingSnapshot
  /** For payment_* entries: the payment, and for edits what it was before. */
  detail: { payment: PaymentRecord; before?: PaymentRecord } | null
}

export interface CountRow {
  key: string
  events: number
  income: number
}

export interface Totals {
  events: number
  bookedDays: number
  income: number
}

export interface AnalyticsDetail extends Totals {
  byType: CountRow[]
  bySpace: CountRow[]
  byMonth: CountRow[] // key = YYYY-MM
}

export interface AnalyticsSummary {
  lifetime: Totals
  year: Totals
  month: Totals
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date')
const time = z
  .string()
  .regex(/^\d{2}:\d{2}(:\d{2})?$/, 'Invalid time')
  .nullable()
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v ? v : null))

const bookingObject = z.object({
  eventType: z.string().trim().min(1, 'Event type is required').max(80),
  customerName: optionalText(120),
  phone: optionalText(40),
  startDate: date,
  startSlot: z.enum(SLOT_IDS),
  startTime: time,
  endDate: date,
  endSlot: z.enum(SLOT_IDS),
  endTime: time,
  spaces: z.array(z.enum(SPACE_IDS)).min(1, 'Pick at least one space'),
  amount: z.number().int().min(0).max(100_000_000).nullable(),
  notes: optionalText(2000),
})

type BookingObject = z.infer<typeof bookingObject>
const bookingChecks = (b: BookingObject, ctx: z.RefinementCtx) => {
  if (b.endDate < b.startDate) ctx.addIssue({ code: 'custom', message: 'End date is before start date', path: ['endDate'] })
  if (b.startSlot === 'time' && !b.startTime) ctx.addIssue({ code: 'custom', message: 'Pick a start time', path: ['startTime'] })
  if (b.endSlot === 'time' && !b.endTime) ctx.addIssue({ code: 'custom', message: 'Pick an end time', path: ['endTime'] })
}

const paymentFields = {
  amount: z.number().int().min(1, 'Enter the amount paid').max(100_000_000),
  paidOn: date,
}
/** A new payment must say how it was paid. */
export const paymentInput = z.object({ ...paymentFields, method: z.enum(PAYMENT_METHODS, { error: 'Pick Cash or UPI' }) })
/** An edited payment may stay "Not recorded" (null) if it already was; the server checks that. */
export const paymentUpdateInput = z.object({ ...paymentFields, method: z.enum(PAYMENT_METHODS).nullable() })

export const statusInput = z.object({ status: z.enum(BOOKING_STATUSES) })

/** Edit form: booking details and total only. */
export const bookingInput = bookingObject.superRefine(bookingChecks)

/** New booking: details plus status and any payments taken at booking time. */
export const newBookingInput = bookingObject
  .extend({
    status: z.enum(BOOKING_STATUSES).default('confirmed'),
    payments: z.array(paymentInput).max(50).default([]),
  })
  .superRefine((b, ctx) => {
    bookingChecks(b, ctx)
    const paid = b.payments.reduce((sum, p) => sum + p.amount, 0)
    if (paid > 0 && paid > (b.amount ?? 0))
      ctx.addIssue({ code: 'custom', message: 'Payments are more than the total amount', path: ['payments'] })
  })
