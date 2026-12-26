import { Hono } from 'hono'
import { z } from 'zod'
import { EVENT_TYPES, MAX_PHOTOS, OTHER_EVENT, SPACE_IDS, SPACE_OPTION_IDS } from '../../shared/constants'
import {
  bookingInput,
  newBookingInput,
  paymentInput,
  paymentUpdateInput,
  photoSignInput,
  photosRegisterInput,
  statusInput,
  type Booking,
  type BookingDetail,
  type HistoryEntry,
  type PaymentAllRow,
  type PhotoUploadTickets,
} from '../../shared/types'
import { cloudinary, destroyPhoto, isGenuineUpload, PHOTO_FOLDER, signParams } from '../lib/cloudinary'
import { db, HttpError, type AppEnv, type Env, type Sql } from '../env'
import { BOOKING_COLS, cols, loadBooking, money, snapshotToBooking, SPACE_OPTION_SQL } from '../lib/bookings'
import { requireAuth } from '../middleware'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const listQuery = z.object({
  from: date.optional(),
  to: date.optional(),
  q: z.string().trim().max(100).optional(),
  type: z.string().max(80).optional(),
  space: z.enum(SPACE_OPTION_IDS).optional(),
  scope: z.enum(['upcoming', 'past', 'all']).default('all'),
  today: date.optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
})
const overlapQuery = z.object({
  start: date,
  end: date,
  spaces: z.string().transform((s) => s.split(',').filter((x) => (SPACE_IDS as string[]).includes(x))),
  exclude: z.uuid().optional(),
})

const bookingId = (raw: string) => {
  const id = z.uuid().safeParse(raw)
  if (!id.success) throw new HttpError(404, 'Booking not found')
  return id.data
}
const paymentId = (raw: string) => {
  const id = Number(raw)
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, 'Payment not found')
  return id
}

function toRow<T extends z.infer<typeof bookingInput>>(b: T): T {
  return {
    ...b,
    startTime: b.startSlot === 'time' ? b.startTime : null,
    endTime: b.endSlot === 'time' ? b.endTime : null,
  }
}

/**
 * Runs a bookings write and records the resulting row in booking_history, atomically,
 * then returns the booking with its payments.
 */
async function writeWithHistory(
  env: Env,
  sql: Sql,
  userId: string,
  action: string,
  write: ReturnType<Sql>,
): Promise<BookingDetail> {
  const [row] = await sql`
    with b as (${write}),
    h as (
      insert into booking_history (booking_id, user_id, action, snapshot)
      select id, user_id, ${action}, to_jsonb(b) from b
    )
    select id from b`
  if (!row) throw new HttpError(404, 'Booking not found')
  return loadBooking(env, sql, row.id, userId)
}

/** Total paid so far for a booking, optionally leaving one payment out (the one being edited). */
async function paidSoFar(sql: Sql, id: string, userId: string, exceptPaymentId: number | null = null) {
  const [r] = await sql`
    select coalesce(sum(amount), 0)::int as paid from booking_payments
    where booking_id = ${id} and user_id = ${userId} and id is distinct from ${exceptPaymentId}::bigint`
  return r.paid as number
}

/** Explains why a payment write matched no rows. */
async function paymentRefused(sql: Sql, id: string, userId: string, amount: number, exceptPaymentId: number | null): Promise<never> {
  const [b] = await sql`select amount, deleted_at from bookings where id = ${id} and user_id = ${userId}`
  if (!b) throw new HttpError(404, 'Booking not found')
  if (b.deleted_at) throw new HttpError(409, 'This booking is in Trash. Restore it first.')
  if (b.amount == null) throw new HttpError(400, 'Add a total amount (Edit) before recording payments')
  const paid = await paidSoFar(sql, id, userId, exceptPaymentId)
  if (paid + amount > b.amount)
    throw new HttpError(400, `That's more than the balance. Balance left: ${money(Math.max(b.amount - paid, 0))}`)
  throw new HttpError(409, 'Could not save the payment. Please try again.')
}

const historyRow = (r: Record<string, any>): HistoryEntry => ({
  id: Number(r.id),
  bookingId: r.booking_id,
  action: r.action,
  changedAt: r.changed_at,
  snapshot: snapshotToBooking(r.snapshot),
  detail: r.detail ?? null,
})

export const bookingRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  .get('/', async (c) => {
    const f = listQuery.parse(c.req.query())
    const params: unknown[] = [c.get('userId')]
    const p = (v: unknown) => `$${params.push(v)}`
    const where = ['user_id = $1', 'deleted_at is null']

    if (f.from) where.push(`end_date >= ${p(f.from)}`)
    if (f.to) where.push(`start_date <= ${p(f.to)}`)
    if (f.space) where.push(`(${SPACE_OPTION_SQL}) = ${p(f.space)}`)
    if (f.type === OTHER_EVENT) where.push(`not (event_type = any(${p([...EVENT_TYPES])}))`)
    else if (f.type) where.push(`event_type = ${p(f.type)}`)
    if (f.q) {
      const like = p(`%${f.q.replace(/[\\%_]/g, '\\$&')}%`)
      where.push(`(customer_name ilike ${like} or phone ilike ${like} or notes ilike ${like} or event_type ilike ${like})`)
    }
    const today = f.today ?? new Date().toISOString().slice(0, 10)
    if (f.scope === 'upcoming') where.push(`end_date >= ${p(today)}`)
    if (f.scope === 'past') where.push(`end_date < ${p(today)}`)

    const dir = f.scope === 'past' ? 'desc' : 'asc'
    const rows = await db(c.env).query(
      `select ${BOOKING_COLS} from bookings where ${where.join(' and ')}
       order by start_date ${dir}, start_time ${dir} nulls first, created_at limit ${p(f.limit)}`,
      params,
    )
    return c.json(rows as Booking[])
  })

  .get('/overlaps', async (c) => {
    const f = overlapQuery.parse(c.req.query())
    if (!f.spaces.length) return c.json([])
    const sql = db(c.env)
    const rows = await sql`
      select ${cols(sql)} from bookings
      where user_id = ${c.get('userId')} and deleted_at is null
        and start_date <= ${f.end} and end_date >= ${f.start}
        and spaces && ${f.spaces}::text[]
        and id is distinct from ${f.exclude ?? null}::uuid
      order by start_date`
    return c.json(rows as Booking[])
  })

  .get('/:id', async (c) => {
    return c.json(await loadBooking(c.env, db(c.env), bookingId(c.req.param('id')), c.get('userId')))
  })

  .get('/:id/history', async (c) => {
    const rows = await db(c.env)`
      select id, booking_id, action, changed_at, snapshot, detail from booking_history
      where booking_id = ${bookingId(c.req.param('id'))} and user_id = ${c.get('userId')}
      order by changed_at desc, id desc`
    return c.json(rows.map(historyRow))
  })

  /** New booking, with its status and any payments taken at booking time, in one statement. */
  .post('/', async (c) => {
    const b = toRow(newBookingInput.parse(await c.req.json()))
    const userId = c.get('userId')
    const sql = db(c.env)
    const [row] = await sql`
      with b as (
        insert into bookings (user_id, event_type, customer_name, phone, start_date, start_slot, start_time,
                              end_date, end_slot, end_time, spaces, amount, notes, status)
        values (${userId}, ${b.eventType}, ${b.customerName}, ${b.phone}, ${b.startDate}, ${b.startSlot},
                ${b.startTime}, ${b.endDate}, ${b.endSlot}, ${b.endTime}, ${b.spaces}::text[], ${b.amount}, ${b.notes},
                ${b.status})
        returning *
      ),
      p as (
        insert into booking_payments (booking_id, user_id, amount, method, paid_on)
        select b.id, b.user_id, x.amount, x.method, x."paidOn"::date
        from b, jsonb_to_recordset(${JSON.stringify(b.payments)}::jsonb) as x(amount int, method text, "paidOn" text)
      ),
      h as (
        insert into booking_history (booking_id, user_id, action, snapshot)
        select id, user_id, 'created', to_jsonb(b) from b
      )
      select id from b`
    return c.json(await loadBooking(c.env, sql, row.id, userId), 201)
  })

  /** Edit booking details and total. Status and payments have their own routes below. */
  .put('/:id', async (c) => {
    const id = bookingId(c.req.param('id'))
    const userId = c.get('userId')
    const b = toRow(bookingInput.parse(await c.req.json()))
    const sql = db(c.env)
    const paid = await paidSoFar(sql, id, userId)
    if (paid > (b.amount ?? 0))
      throw new HttpError(400, `Total can't be less than what's already paid (${money(paid)})`)
    const booking = await writeWithHistory(
      c.env,
      sql,
      userId,
      'updated',
      sql`update bookings set event_type = ${b.eventType}, customer_name = ${b.customerName}, phone = ${b.phone},
                start_date = ${b.startDate}, start_slot = ${b.startSlot}, start_time = ${b.startTime},
                end_date = ${b.endDate}, end_slot = ${b.endSlot}, end_time = ${b.endTime},
                spaces = ${b.spaces}::text[], amount = ${b.amount}, notes = ${b.notes}, updated_at = now()
          where id = ${id} and user_id = ${userId} and deleted_at is null
            and coalesce(${b.amount}::int, 0) >= (select coalesce(sum(amount), 0) from booking_payments where booking_id = bookings.id)
          returning *`,
    )
    return c.json(booking)
  })

  .patch('/:id/status', async (c) => {
    const id = bookingId(c.req.param('id'))
    const userId = c.get('userId')
    const { status } = statusInput.parse(await c.req.json())
    const sql = db(c.env)
    const current = await loadBooking(c.env, sql, id, userId)
    if (current.deletedAt) throw new HttpError(409, 'This booking is in Trash. Restore it first.')
    if (current.status === status) return c.json(current)
    const booking = await writeWithHistory(
      c.env,
      sql,
      userId,
      'status_changed',
      sql`update bookings set status = ${status}, updated_at = now()
          where id = ${id} and user_id = ${userId} and deleted_at is null
          returning *`,
    )
    return c.json(booking)
  })

  .post('/:id/payments', async (c) => {
    const id = bookingId(c.req.param('id'))
    const userId = c.get('userId')
    const p = paymentInput.parse(await c.req.json())
    const sql = db(c.env)
    // Inserts only if the booking is live, has a total and the payment fits in the balance.
    const [row] = await sql`
      with bk as (
        select * from bookings
        where id = ${id} and user_id = ${userId} and deleted_at is null and amount is not null
          and amount >= ${p.amount}::int + (select coalesce(sum(amount), 0) from booking_payments where booking_id = ${id})
      ),
      p as (
        insert into booking_payments (booking_id, user_id, amount, method, paid_on)
        select id, user_id, ${p.amount}::int, ${p.method}::text, ${p.paidOn}::date from bk
        returning amount, method, paid_on::text as "paidOn"
      ),
      h as (
        insert into booking_history (booking_id, user_id, action, snapshot, detail)
        select bk.id, bk.user_id, 'payment_added', to_jsonb(bk), jsonb_build_object('payment', to_jsonb(p)) from bk, p
      )
      select 1 as ok from p`
    if (!row) await paymentRefused(sql, id, userId, p.amount, null)
    return c.json(await loadBooking(c.env, sql, id, userId), 201)
  })

  .put('/:id/payments/:paymentId', async (c) => {
    const id = bookingId(c.req.param('id'))
    const pid = paymentId(c.req.param('paymentId'))
    const userId = c.get('userId')
    const p = paymentUpdateInput.parse(await c.req.json())
    const sql = db(c.env)
    const [old] = await sql`select method from booking_payments where id = ${pid} and booking_id = ${id} and user_id = ${userId}`
    if (!old) throw new HttpError(404, 'Payment not found')
    // "Not recorded" can be kept on an old payment, but a payment with a method can't go back to it.
    if (p.method == null && old.method != null) throw new HttpError(400, 'Pick Cash or UPI')
    const [row] = await sql`
      with old as (
        select amount, method, paid_on::text as "paidOn" from booking_payments
        where id = ${pid} and booking_id = ${id} and user_id = ${userId}
      ),
      bk as (
        select * from bookings
        where id = ${id} and user_id = ${userId} and deleted_at is null and amount is not null
          and exists (select 1 from old)
          and amount >= ${p.amount}::int + (select coalesce(sum(amount), 0) from booking_payments
                                            where booking_id = ${id} and id <> ${pid})
      ),
      p as (
        update booking_payments set amount = ${p.amount}::int, method = ${p.method}::text, paid_on = ${p.paidOn}::date, updated_at = now()
        where id = ${pid} and booking_id = (select id from bk)
        returning amount, method, paid_on::text as "paidOn"
      ),
      h as (
        insert into booking_history (booking_id, user_id, action, snapshot, detail)
        select bk.id, bk.user_id, 'payment_updated', to_jsonb(bk),
               jsonb_build_object('payment', to_jsonb(p), 'before', (select to_jsonb(old) from old))
        from bk, p
      )
      select 1 as ok from p`
    if (!row) await paymentRefused(sql, id, userId, p.amount, pid)
    return c.json(await loadBooking(c.env, sql, id, userId))
  })

  .delete('/:id/payments/:paymentId', async (c) => {
    const id = bookingId(c.req.param('id'))
    const pid = paymentId(c.req.param('paymentId'))
    const userId = c.get('userId')
    const sql = db(c.env)
    const [row] = await sql`
      with bk as (
        select * from bookings where id = ${id} and user_id = ${userId} and deleted_at is null
      ),
      p as (
        delete from booking_payments
        where id = ${pid} and user_id = ${userId} and booking_id = (select id from bk)
        returning amount, method, paid_on::text as "paidOn"
      ),
      h as (
        insert into booking_history (booking_id, user_id, action, snapshot, detail)
        select bk.id, bk.user_id, 'payment_deleted', to_jsonb(bk), jsonb_build_object('payment', to_jsonb(p)) from bk, p
      )
      select 1 as ok from p`
    if (!row) throw new HttpError(404, 'Payment not found')
    return c.json(await loadBooking(c.env, sql, id, userId))
  })

  /** Signs uploads so the phone can send photos straight to Cloudinary. Checks the 20-photo limit first. */
  .post('/:id/photos/sign', async (c) => {
    const id = bookingId(c.req.param('id'))
    const userId = c.get('userId')
    const { count } = photoSignInput.parse(await c.req.json())
    const cld = cloudinary(c.env)
    const sql = db(c.env)
    const [b] = await sql`
      select deleted_at, (select count(*)::int from booking_photos where booking_id = ${id}) as photos
      from bookings where id = ${id} and user_id = ${userId}`
    if (!b) throw new HttpError(404, 'Booking not found')
    if (b.deleted_at) throw new HttpError(409, 'This booking is in Trash. Restore it first.')
    const room = MAX_PHOTOS - b.photos
    if (count > room) throw new HttpError(400, room > 0 ? `Only ${room} more photos can be added` : `This booking already has ${MAX_PHOTOS} photos`)
    const timestamp = Math.floor(Date.now() / 1000)
    const uploads = await Promise.all(
      Array.from({ length: count }, async () => {
        const publicId = `${PHOTO_FOLDER}/${id}/${crypto.randomUUID()}`
        const signature = await signParams({ public_id: publicId, timestamp, type: 'authenticated' }, cld.apiSecret)
        return { publicId, timestamp, signature }
      }),
    )
    const tickets: PhotoUploadTickets = {
      uploadUrl: `https://api.cloudinary.com/v1_1/${cld.cloudName}/image/upload`,
      apiKey: cld.apiKey,
      uploads,
    }
    return c.json(tickets)
  })

  /** Records photos the phone uploaded, after checking Cloudinary really stored them for this booking. */
  .post('/:id/photos', async (c) => {
    const id = bookingId(c.req.param('id'))
    const userId = c.get('userId')
    const { photos } = photosRegisterInput.parse(await c.req.json())
    const cld = cloudinary(c.env)
    for (const p of photos) {
      const ours = p.publicId.startsWith(`${PHOTO_FOLDER}/${id}/`)
      if (!ours || !(await isGenuineUpload(p.publicId, p.version, p.signature, cld.apiSecret)))
        throw new HttpError(400, 'Photo upload could not be verified')
    }
    const sql = db(c.env)
    // Inserts only if the booking is live and stays within the photo limit; one history entry for the batch.
    const [row] = await sql`
      with bk as (
        select * from bookings
        where id = ${id} and user_id = ${userId} and deleted_at is null
          and (select count(*) from booking_photos where booking_id = ${id}) + ${photos.length}::int <= ${MAX_PHOTOS}::int
      ),
      ins as (
        insert into booking_photos (booking_id, user_id, public_id, version, format, width, height, bytes)
        select bk.id, bk.user_id, x."publicId", x.version, x.format, x.width, x.height, x.bytes
        from bk, jsonb_to_recordset(${JSON.stringify(photos)}::jsonb)
             as x("publicId" text, version bigint, format text, width int, height int, bytes int)
        on conflict (public_id) do nothing
        returning 1
      ),
      h as (
        insert into booking_history (booking_id, user_id, action, snapshot, detail)
        select bk.id, bk.user_id, 'photos_added', to_jsonb(bk), jsonb_build_object('photos', (select count(*) from ins)) from bk
      )
      select exists (select 1 from bk) as ok`
    if (!row.ok) {
      // Refused (limit reached or booking gone): remove the uploaded files so they don't linger in storage.
      await Promise.allSettled(photos.map((p) => destroyPhoto(cld, p.publicId)))
      const [b] = await sql`select deleted_at from bookings where id = ${id} and user_id = ${userId}`
      if (!b) throw new HttpError(404, 'Booking not found')
      if (b.deleted_at) throw new HttpError(409, 'This booking is in Trash. Restore it first.')
      throw new HttpError(400, `A booking can have at most ${MAX_PHOTOS} photos`)
    }
    return c.json(await loadBooking(c.env, sql, id, userId), 201)
  })

  .delete('/:id/photos/:photoId', async (c) => {
    const id = bookingId(c.req.param('id'))
    const photoId = z.uuid().safeParse(c.req.param('photoId'))
    if (!photoId.success) throw new HttpError(404, 'Photo not found')
    const userId = c.get('userId')
    const sql = db(c.env)
    const [photo] = await sql`
      select ph.public_id, b.deleted_at from booking_photos ph join bookings b on b.id = ph.booking_id
      where ph.id = ${photoId.data} and ph.booking_id = ${id} and ph.user_id = ${userId}`
    if (!photo) throw new HttpError(404, 'Photo not found')
    if (photo.deleted_at) throw new HttpError(409, 'This booking is in Trash. Restore it first.')
    await destroyPhoto(cloudinary(c.env), photo.public_id)
    await sql`
      with bk as (select * from bookings where id = ${id} and user_id = ${userId}),
      d as (delete from booking_photos where id = ${photoId.data} and booking_id = ${id} and user_id = ${userId} returning 1)
      insert into booking_history (booking_id, user_id, action, snapshot, detail)
      select bk.id, bk.user_id, 'photo_deleted', to_jsonb(bk), jsonb_build_object('photos', 1) from bk, d`
    return c.json(await loadBooking(c.env, sql, id, userId))
  })

  .delete('/:id', async (c) => {
    const sql = db(c.env)
    const booking = await writeWithHistory(
      c.env,
      sql,
      c.get('userId'),
      'deleted',
      sql`update bookings set deleted_at = now(), updated_at = now()
          where id = ${bookingId(c.req.param('id'))} and user_id = ${c.get('userId')} and deleted_at is null
          returning *`,
    )
    return c.json(booking)
  })

  /**
   * Brings a booking's details and status back to one of its history entries (also un-deletes it).
   * Payments are never touched: they are real money received and only change when edited directly.
   */
  .post('/:id/restore/:historyId', async (c) => {
    const id = bookingId(c.req.param('id'))
    const userId = c.get('userId')
    const historyId = Number(c.req.param('historyId'))
    if (!Number.isInteger(historyId)) throw new HttpError(404, 'Version not found')
    const sql = db(c.env)
    const [version] = await sql`
      select (snapshot->>'amount')::int as amount from booking_history
      where id = ${historyId} and booking_id = ${id} and user_id = ${userId}`
    if (!version) throw new HttpError(404, 'Version not found')
    const paid = await paidSoFar(sql, id, userId)
    if (paid > (version.amount ?? 0))
      throw new HttpError(
        400,
        `That version's total (${version.amount == null ? 'none' : money(version.amount)}) is less than what's already paid (${money(paid)})`,
      )
    const booking = await writeWithHistory(
      c.env,
      sql,
      userId,
      'restored',
      sql`update bookings set
            event_type = s.j->>'event_type', customer_name = s.j->>'customer_name', phone = s.j->>'phone',
            start_date = (s.j->>'start_date')::date, start_slot = s.j->>'start_slot',
            start_time = (s.j->>'start_time')::time,
            end_date = (s.j->>'end_date')::date, end_slot = s.j->>'end_slot', end_time = (s.j->>'end_time')::time,
            spaces = array(select jsonb_array_elements_text(s.j->'spaces')),
            amount = (s.j->>'amount')::int, notes = s.j->>'notes',
            status = coalesce(s.j->>'status', 'confirmed'),
            deleted_at = null, updated_at = now()
          from (select snapshot as j from booking_history
                where id = ${historyId} and booking_id = ${id} and user_id = ${userId}) s
          where bookings.id = ${id} and bookings.user_id = ${userId}
          returning bookings.*`,
    )
    return c.json(booking)
  })

export const trashRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  .get('/', async (c) => {
    const sql = db(c.env)
    const rows = await sql`
      select ${cols(sql)} from bookings
      where user_id = ${c.get('userId')} and deleted_at is not null
      order by deleted_at desc`
    return c.json(rows as Booking[])
  })

  .post('/:id/restore', async (c) => {
    const sql = db(c.env)
    const booking = await writeWithHistory(
      c.env,
      sql,
      c.get('userId'),
      'restored',
      sql`update bookings set deleted_at = null, updated_at = now()
          where id = ${bookingId(c.req.param('id'))} and user_id = ${c.get('userId')} and deleted_at is not null
          returning *`,
    )
    return c.json(booking)
  })

export const historyRoutes = new Hono<AppEnv>().use(requireAuth).get('/', async (c) => {
  const limit = Math.min(Number(c.req.query('limit')) || 100, 500)
  const rows = await db(c.env)`
    select h.id, h.booking_id, h.action, h.changed_at, h.snapshot, h.detail
    from booking_history h
    where h.user_id = ${c.get('userId')}
    order by h.changed_at desc, h.id desc
    limit ${limit}`
  return c.json(rows.map(historyRow))
})

/** Every payment on live bookings, for the Excel export. */
export const paymentRoutes = new Hono<AppEnv>().use(requireAuth).get('/', async (c) => {
  const sql = db(c.env)
  const rows = await sql`
    select p.id::int as id, p.amount, p.method, p.paid_on::text as "paidOn", p.booking_id as "bookingId"
    from booking_payments p join bookings b on b.id = p.booking_id
    where p.user_id = ${c.get('userId')} and b.deleted_at is null
    order by p.paid_on, p.id`
  return c.json(rows as PaymentAllRow[])
})
