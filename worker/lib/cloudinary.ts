import { HttpError, type Env } from '../env'

// Cloudinary signing, following https://cloudinary.com/documentation/authentication_signatures.
// Photos are uploaded as type "authenticated": they can only be opened through links signed with the API secret.

export interface Cloudinary {
  cloudName: string
  apiKey: string
  apiSecret: string
}

export const PHOTO_FOLDER = 'hall-bookings'
export const THUMB_TRANSFORM = 'c_fill,w_360,h_360,q_auto,f_auto'
export const FULL_TRANSFORM = 'c_limit,w_1600,h_1600,q_auto,f_auto'

/** The Cloudinary account from the Worker's secrets, or a clear error if it hasn't been set up. */
export function cloudinary(env: Env): Cloudinary {
  const { CLOUDINARY_CLOUD_NAME: cloudName, CLOUDINARY_API_KEY: apiKey, CLOUDINARY_API_SECRET: apiSecret } = env
  if (!cloudName || !apiKey || !apiSecret) throw new HttpError(503, 'Photo storage is not set up yet (Cloudinary keys missing)')
  return { cloudName, apiKey, apiSecret }
}

const enc = new TextEncoder()
async function sha1(text: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-1', enc.encode(text)))
}
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
const b64url = (bytes: Uint8Array) => {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Signature for an Upload API call: params sorted by name, joined as a=1&b=2, secret appended, SHA-1 hex. */
export async function signParams(params: Record<string, string | number>, apiSecret: string) {
  const toSign = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&')
  return hex(await sha1(toSign + apiSecret))
}

/** True if an upload response really came from Cloudinary for this account. */
export async function isGenuineUpload(publicId: string, version: number, signature: string, apiSecret: string) {
  return hex(await sha1(`public_id=${publicId}&version=${version}${apiSecret}`)) === signature
}

/** Signed delivery link: https://res.cloudinary.com/<cloud>/image/authenticated/s--SIG--/<transform>/<public_id>.<ext> */
export async function photoUrl(c: Cloudinary, publicId: string, format: string, transform: string) {
  const path = `${transform}/${publicId}.${format}`
  const sig = b64url(await sha1(path + c.apiSecret)).slice(0, 8)
  return `https://res.cloudinary.com/${c.cloudName}/image/authenticated/s--${sig}--/${path}`
}

/** Deletes a photo from Cloudinary and clears it from the CDN. "not found" counts as done. */
export async function destroyPhoto(c: Cloudinary, publicId: string) {
  const params = { invalidate: 'true', public_id: publicId, timestamp: Math.floor(Date.now() / 1000), type: 'authenticated' }
  const body = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    api_key: c.apiKey,
    signature: await signParams(params, c.apiSecret),
  })
  const res = await fetch(`https://api.cloudinary.com/v1_1/${c.cloudName}/image/destroy`, { method: 'POST', body })
  const json = (await res.json().catch(() => null)) as { result?: string } | null
  if (!res.ok || (json?.result !== 'ok' && json?.result !== 'not found')) {
    throw new HttpError(502, 'Could not delete the photo from storage. Please try again.')
  }
}
