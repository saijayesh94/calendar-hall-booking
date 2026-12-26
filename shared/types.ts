import { z } from 'zod'
import {
  BOOKING_STATUSES,
  MAX_PHOTOS,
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
  photoCount: number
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

/** A decoration photo, with signed links to a square thumbnail and a full-size version. */
export interface Photo {
  id: string
  width: number
  height: number
  thumbUrl: string
  url: string
  createdAt: string
}

/** One booking with its payments and photos (GET /bookings/:id and every booking write). */
export interface BookingDetail extends Booking {
  payments: Payment[]
  photos: Photo[]
}

/** Everything the phone needs to upload photos straight to Cloudinary; the API secret never leaves the server. */
export interface PhotoUploadTickets {
  uploadUrl: string
  apiKey: string
  uploads: { publicId: string; timestamp: number; signature: string }[]
}

/** What Cloudinary returns for an upload, passed back to the server to record the photo. */
export interface UploadedPhoto {
  publicId: string
  version: number
  format: string
  width: number
  height: number
  bytes: number
  signature: string
}

/** What the edit form saves: status, payments and photos are changed on the details screen instead. */
export type BookingFields = Omit<Booking, 'id' | 'createdAt' | 'updatedAt' | 'deletedAt' | 'status' | 'paid' | 'photoCount'>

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
  | 'photos_added'
  | 'photo_deleted'

/** The booking as it was saved in history (paid and photoCount are not part of the snapshot). */
export type BookingSnapshot = Omit<Booking, 'paid' | 'photoCount'>

export interface HistoryEntry {
  id: number
  bookingId: string
  action: HistoryAction
  changedAt: string
  snapshot: BookingSnapshot
  /** payment_*: the payment (and for edits what it was before). photos_added / photo_deleted: how many photos. */
  detail: { payment?: PaymentRecord; before?: PaymentRecord; photos?: number } | null
}

// ---- Analytics: confirmed bookings only, except where noted ----

export interface CountRow {
  key: string
  events: number
  booked: number // total price of these bookings
}

export interface MonthRow extends CountRow {
  collected: number // payments received in this month (by payment date)
}

/** Money received, split by how it was paid. key 'none' = "Not recorded". */
export interface MethodRow {
  key: PaymentMethod | 'none'
  amount: number
  count: number
}

export interface Totals {
  events: number
  bookedDays: number
  booked: number // total price of confirmed bookings that start in the range
  due: number // still owed on those same bookings
  collected: number // every payment received in the range (by payment date), whatever the booking's status
  pendingEvents: number // pending bookings starting in the range, not counted above
  pendingValue: number
}

export interface AnalyticsDetail extends Totals {
  byType: CountRow[]
  bySpace: CountRow[]
  byMonth: MonthRow[] // key = YYYY-MM
  byMethod: MethodRow[]
}

/** A confirmed booking that still owes money. */
export interface DueRow {
  id: string
  customerName: string | null
  eventType: string
  startDate: string
  endDate: string
  amount: number
  paid: number
  due: number
  overdue: boolean // the event is over and money is still owed
}

export interface AnalyticsSummary {
  lifetime: Totals
  year: Totals
  month: Totals
  due: { total: number; overdue: number; rows: DueRow[] }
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

export const photoSignInput = z.object({ count: z.number().int().min(1).max(MAX_PHOTOS) })
export const photosRegisterInput = z.object({
  photos: z
    .array(
      z.object({
        publicId: z.string().max(200),
        version: z.number().int().positive(),
        format: z.string().regex(/^[a-z0-9]{2,5}$/),
        width: z.number().int().positive().max(20000),
        height: z.number().int().positive().max(20000),
        bytes: z.number().int().positive().max(50_000_000),
        signature: z.string().regex(/^[0-9a-f]{40}$/),
      }),
    )
    .min(1)
    .max(MAX_PHOTOS),
})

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
