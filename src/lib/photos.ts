import type { PhotoUploadTickets, UploadedPhoto } from '../../shared/types'

/**
 * Shrinks a camera/gallery photo on the phone before upload: longest side at most 1600px, JPEG ~82% quality.
 * Drawing onto a canvas also applies the photo's rotation and drops its metadata (including GPS location).
 */
export async function shrinkPhoto(file: File, maxSide = 1600, quality = 0.82): Promise<Blob> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error(`Couldn't read "${file.name}". Try a JPEG or PNG photo.`)
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const width = Math.round(bitmap.width * scale)
  const height = Math.round(bitmap.height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not prepare the photo'))), 'image/jpeg', quality),
  )
}

/** Uploads one photo straight to Cloudinary with a server-made signature, reporting progress from 0 to 1. */
export function uploadPhoto(
  tickets: PhotoUploadTickets,
  ticket: PhotoUploadTickets['uploads'][number],
  photo: Blob,
  onProgress: (fraction: number) => void,
): Promise<UploadedPhoto> {
  const form = new FormData()
  form.append('file', photo, 'photo.jpg')
  form.append('api_key', tickets.apiKey)
  form.append('timestamp', String(ticket.timestamp))
  form.append('public_id', ticket.publicId)
  form.append('type', 'authenticated')
  form.append('signature', ticket.signature)

  return new Promise((resolve, reject) => {
    // XMLHttpRequest rather than fetch: only it reports upload progress.
    const xhr = new XMLHttpRequest()
    xhr.open('POST', tickets.uploadUrl)
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
    xhr.onerror = () => reject(new Error('Upload failed. Check your internet connection.'))
    xhr.onload = () => {
      let body: any = null
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        // handled below
      }
      if (xhr.status < 200 || xhr.status >= 300 || !body?.public_id) {
        reject(new Error(body?.error?.message ? `Upload failed: ${body.error.message}` : 'Upload failed'))
        return
      }
      resolve({
        publicId: body.public_id,
        version: body.version,
        format: body.format,
        width: body.width,
        height: body.height,
        bytes: body.bytes,
        signature: body.signature,
      })
    }
    xhr.send(form)
  })
}
