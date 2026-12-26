// One-time fill of booking_payments for bookings made before payments were tracked.
//   node scripts/backfill-payments.mjs           dry run: prints what it would add, changes nothing
//   node scripts/backfill-payments.mjs --apply   adds the payments (in one transaction)
//
// Agreed rules (26 Dec 2026):
// - Past events (ended before CUTOFF) with a total: fully paid, one payment of the whole total on the end date.
// - Bookings with an advance written in their notes: an "Advance" payment dated the day the booking was entered.
//   For a past one, the rest of the total is a second payment on the end date.
// - Every other booking: nothing (Paid stays 0; the user adds payments later).
// - Method is null ("Not recorded"): it was never written down. It can be edited later in the app.
// - No booking_history entries. Bookings that already have payments are skipped, so re-running is safe.
import { neon } from '@neondatabase/serverless'
import { loadDevVars } from './env.mjs'

const APPLY = process.argv.includes('--apply')
const CUTOFF = '2026-12-26' // fixed: bookings ending on/after this date are upcoming, whenever this runs

/** Advances read from booking notes on 26 Dec 2026, by booking id. */
const ADVANCES = {
  'b2af1c88-abda-4f01-852d-1ffe55b33db8': 11000, // event 16 Dec 2026 (past)
  '8aff3ac7-0fbc-4cf1-ac15-dace6492a0ab': 10000, // event 27 Dec 2026
  '497bca97-2e06-4ae2-b661-89f2ba073e7b': 5000, //  event 1 Jan 2027
  'eae813d9-f998-4782-92b9-bda6d9789d59': 5000, //  event 10 Jan 2027
  '210b3bb2-2b06-4462-ae23-4b99e0c3bb29': 5000, //  event 8 Feb 2027
  '1e1acc0d-7481-4676-b376-57d6f43c5ed4': 5000, //  event 15 Feb 2027
}

const sql = neon(loadDevVars().DATABASE_URL)
const inr = (n) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n)

const [{ t }] = await sql`select to_regclass('booking_payments') as t`
if (!t) {
  console.error('booking_payments does not exist yet. Run `npm run db:migrate` first.')
  process.exit(1)
}

const bookings = await sql`
  select b.id, b.user_id, coalesce(b.customer_name, b.event_type) as who, b.end_date::text as end_date, b.amount,
         (b.created_at at time zone 'Asia/Kolkata')::date::text as entered_on,
         exists (select 1 from booking_payments p where p.booking_id = b.id) as has_payments
  from bookings b
  where b.deleted_at is null and b.amount > 0
  order by b.start_date`

const plan = []
const skipped = []
for (const b of bookings) {
  const advance = ADVANCES[b.id]
  const past = b.end_date < CUTOFF
  if (!advance && !past) continue
  if (b.has_payments) {
    skipped.push(b)
    continue
  }
  if (advance > b.amount) throw new Error(`Advance ${advance} is more than the total ${b.amount} for ${b.id}`)
  const payments = []
  if (advance) payments.push({ amount: advance, paidOn: b.entered_on, label: 'Advance' })
  if (past && b.amount - (advance ?? 0) > 0)
    payments.push({ amount: b.amount - (advance ?? 0), paidOn: b.end_date, label: advance ? 'Rest' : 'Full' })
  plan.push({ ...b, past, payments })
}

for (const b of plan) {
  const parts = b.payments.map((p) => `${p.label} ${inr(p.amount)} on ${p.paidOn}`).join(' + ')
  const balance = b.amount - b.payments.reduce((s, p) => s + p.amount, 0)
  console.log(`${b.past ? 'PAST    ' : 'UPCOMING'} ${b.end_date}  ${b.who.slice(0, 28).padEnd(28)} total ${inr(b.amount).padStart(10)}  ${parts}  → balance ${balance ? inr(balance) : 'Fully paid'}`)
}
const rows = plan.flatMap((b) => b.payments.map((p) => ({ ...p, bookingId: b.id, userId: b.user_id })))
const sum = rows.reduce((s, p) => s + p.amount, 0)
console.log(`\n${plan.filter((b) => b.past).length} past bookings marked fully paid, ${plan.filter((b) => !b.past).length} upcoming bookings get an advance.`)
console.log(`${rows.length} payments, ${inr(sum)} in total.`)
if (skipped.length) console.log(`Skipped ${skipped.length} booking(s) that already have payments.`)

if (!APPLY) {
  console.log('\nDry run: nothing was changed. Re-run with --apply to add these payments.')
  process.exit(0)
}
if (!rows.length) {
  console.log('Nothing to add.')
  process.exit(0)
}
await sql.transaction(
  rows.map(
    (p) => sql`insert into booking_payments (booking_id, user_id, amount, method, paid_on)
               select ${p.bookingId}::uuid, ${p.userId}::uuid, ${p.amount}::int, null, ${p.paidOn}::date
               where not exists (select 1 from booking_payments where booking_id = ${p.bookingId}::uuid and paid_on = ${p.paidOn}::date and amount = ${p.amount}::int)`,
  ),
)
console.log(`\nDone: added ${rows.length} payments.`)
