import { useEffect, useRef, useState } from 'react'
import { MAX_PHOTOS } from '../../shared/constants'
import type { BookingDetail, Photo, PhotoUploadTickets, UploadedPhoto } from '../../shared/types'
import { api } from '../lib/api'
import { shrinkPhoto, uploadPhoto } from '../lib/photos'
import { useDeletePhoto, useRegisterPhotos } from '../lib/queries'
import { CameraIcon, ChevronLeft, ChevronRight, CloseIcon, ImageIcon, TrashIcon } from './icons'
import { btnSecondary, useUi } from './ui'

/** Decoration photos on the booking details screen: grid, Camera / Gallery buttons, upload progress, viewer. */
export function PhotoSection({ booking }: { booking: BookingDetail }) {
  const { toast } = useUi()
  const register = useRegisterPhotos()
  const cameraInput = useRef<HTMLInputElement>(null)
  const galleryInput = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<{ done: number; total: number; current: number } | null>(null)
  const [viewing, setViewing] = useState<number | null>(null)

  const photos = booking.photos
  const room = MAX_PHOTOS - photos.length
  const readOnly = !!booking.deletedAt
  const busy = progress !== null

  const onFiles = async (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])]
    input.value = '' // so picking the same photo again still triggers a change
    if (!files.length) return
    if (room <= 0) return toast(`This booking already has ${MAX_PHOTOS} photos`)
    const chosen = files.slice(0, room)
    if (files.length > room) toast(`Only ${room} more ${room === 1 ? 'photo' : 'photos'} can be added. Uploading the first ${room}.`)

    setProgress({ done: 0, total: chosen.length, current: 0 })
    const uploaded: UploadedPhoto[] = []
    const failures: string[] = []
    try {
      const tickets = await api<PhotoUploadTickets>(`/bookings/${booking.id}/photos/sign`, {
        method: 'POST',
        body: { count: chosen.length },
      })
      for (let i = 0; i < chosen.length; i++) {
        try {
          const small = await shrinkPhoto(chosen[i])
          uploaded.push(
            await uploadPhoto(tickets, tickets.uploads[i], small, (f) => setProgress({ done: i, total: chosen.length, current: f })),
          )
        } catch (e) {
          failures.push(e instanceof Error ? e.message : 'Upload failed')
        }
        setProgress({ done: i + 1, total: chosen.length, current: 0 })
      }
      if (uploaded.length) await register.mutateAsync({ bookingId: booking.id, photos: uploaded })
      if (!failures.length) toast(`${uploaded.length} ${uploaded.length === 1 ? 'photo' : 'photos'} added`)
      else if (uploaded.length) toast(`${uploaded.length} added, ${failures.length} failed: ${failures[0]}`)
      else toast(failures[0])
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not upload photos')
    } finally {
      setProgress(null)
    }
  }

  return (
    <section className="mx-4 mb-4">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold tracking-wide text-slate-500 uppercase">Decoration photos</h2>
        <span className="text-sm text-slate-500">
          {photos.length} / {MAX_PHOTOS}
        </span>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-3">
        {photos.length > 0 ? (
          <ul className="grid grid-cols-3 gap-1.5">
            {photos.map((p, i) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => setViewing(i)}
                  className="block aspect-square w-full overflow-hidden rounded-lg bg-slate-100"
                  aria-label={`Open photo ${i + 1} of ${photos.length}`}
                >
                  <img src={p.thumbUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-2 text-center text-sm text-slate-500">No photos yet.</p>
        )}

        {progress && (
          <div className="mt-3" role="status">
            <p className="text-sm text-slate-700">
              Uploading {Math.min(progress.done + 1, progress.total)} of {progress.total}…
            </p>
            <div className="mt-1 h-1.5 rounded-full bg-indigo-100">
              <div
                className="h-1.5 rounded-full bg-indigo-600 transition-[width]"
                style={{ width: `${((progress.done + progress.current) / progress.total) * 100}%` }}
              />
            </div>
          </div>
        )}

        {!readOnly && (
          <>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button type="button" className={btnSecondary} disabled={busy || room <= 0} onClick={() => cameraInput.current?.click()}>
                <CameraIcon width={18} height={18} /> Camera
              </button>
              <button type="button" className={btnSecondary} disabled={busy || room <= 0} onClick={() => galleryInput.current?.click()}>
                <ImageIcon width={18} height={18} /> Gallery
              </button>
            </div>
            {room <= 0 && <p className="mt-2 text-center text-sm text-slate-500">Photo limit reached ({MAX_PHOTOS}).</p>}
            <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => onFiles(e.currentTarget)} />
            <input ref={galleryInput} type="file" accept="image/*" multiple hidden onChange={(e) => onFiles(e.currentTarget)} />
          </>
        )}
      </div>

      {viewing !== null && photos[viewing] && (
        <PhotoViewer
          bookingId={booking.id}
          photos={photos}
          index={viewing}
          readOnly={readOnly}
          onIndex={setViewing}
          onClose={() => setViewing(null)}
        />
      )}
    </section>
  )
}

/** Full-screen photo viewer: swipe or arrows to move, Delete with confirmation. */
function PhotoViewer({
  bookingId,
  photos,
  index,
  readOnly,
  onIndex,
  onClose,
}: {
  bookingId: string
  photos: Photo[]
  index: number
  readOnly: boolean
  onIndex: (i: number) => void
  onClose: () => void
}) {
  const { toast, confirm } = useUi()
  const del = useDeletePhoto()
  const touchX = useRef<number | null>(null)
  const photo = photos[index]
  const go = (step: number) => onIndex((index + step + photos.length) % photos.length)

  // Stay one step ahead: while this photo is on screen, load the next one (and the previous, for swiping back)
  // in the background, so moving to it is instant. Kept in a ref so the loaded images aren't thrown away.
  const preloaded = useRef(new Map<string, HTMLImageElement>())
  useEffect(() => {
    if (photos.length < 2) return
    const neighbours = [photos[(index + 1) % photos.length], photos[(index - 1 + photos.length) % photos.length]]
    for (const p of neighbours) {
      if (preloaded.current.has(p.id)) continue
      const img = new Image()
      img.decoding = 'async'
      img.src = p.url
      img.decode().catch(() => {}) // decode ahead of time too; a failure just means it loads normally later
      preloaded.current.set(p.id, img)
    }
  }, [index, photos])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft') go(-1)
      if (e.key === 'ArrowRight') go(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const onDelete = async () => {
    const ok = await confirm({
      title: 'Delete this photo?',
      message: 'It will be removed permanently.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!ok) return
    try {
      await del.mutateAsync({ bookingId, photoId: photo.id })
      toast('Photo deleted')
      if (photos.length <= 1) onClose()
      else if (index >= photos.length - 1) onIndex(index - 1)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not delete the photo')
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex flex-col bg-black"
      role="dialog"
      aria-modal="true"
      aria-label={`Photo ${index + 1} of ${photos.length}`}
      onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touchX.current === null) return
        const dx = e.changedTouches[0].clientX - touchX.current
        touchX.current = null
        if (Math.abs(dx) > 50 && photos.length > 1) go(dx < 0 ? 1 : -1)
      }}
    >
      <div className="flex items-center justify-between p-2 pt-[max(0.5rem,env(safe-area-inset-top))] text-white">
        <button type="button" onClick={onClose} className="rounded-full p-2 active:bg-white/10" aria-label="Close">
          <CloseIcon />
        </button>
        <span className="text-sm">
          {index + 1} / {photos.length}
        </span>
        {readOnly ? (
          <span className="w-10" />
        ) : (
          <button
            type="button"
            onClick={onDelete}
            disabled={del.isPending}
            className="rounded-full p-2 active:bg-white/10 disabled:opacity-50"
            aria-label="Delete photo"
          >
            <TrashIcon />
          </button>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        <img key={photo.id} src={photo.url} alt={`Decoration photo ${index + 1}`} className="max-h-full max-w-full object-contain" />
        {photos.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => go(-1)}
              className="absolute left-1 rounded-full bg-black/40 p-2 text-white active:bg-black/60"
              aria-label="Previous photo"
            >
              <ChevronLeft />
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              className="absolute right-1 rounded-full bg-black/40 p-2 text-white active:bg-black/60"
              aria-label="Next photo"
            >
              <ChevronRight />
            </button>
          </>
        )}
      </div>
      <div className="pb-[max(0.75rem,env(safe-area-inset-bottom))]" />
    </div>
  )
}
