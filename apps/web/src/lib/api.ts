export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: Record<string, unknown>) { super(message) }
  /** The message for one form field, when the server refused that field. */
  field = (name: string) => (typeof this.details?.[name] === 'string' ? (this.details[name] as string) : undefined)
}
let csrf = ''
let orgId = ''
export const setCsrf = (v: string) => { csrf = v }
export const setOrg = (v: string) => { orgId = v }
let onSignedOut = () => {}
export const whenSignedOut = (fn: () => void) => { onSignedOut = fn }

export async function api<T = unknown>(method: string, path: string, body?: unknown, opts: { raw?: boolean } = {}): Promise<T> {
  const binary = body instanceof Blob
  const res = await fetch(`/api${path}`, {
    method, credentials: 'same-origin', body: body === undefined ? undefined : binary ? body : JSON.stringify(body),
    headers: { ...(csrf && { 'x-csrf-token': csrf }), ...(orgId && { 'x-org-id': orgId }), ...(body !== undefined && { 'content-type': binary ? body.type || 'application/octet-stream' : 'application/json' }) },
  }).catch(() => { throw new ApiError(0, 'offline', 'No connection to the server. Check your internet and try again.') })
  if (!res.ok) {
    const e = (await res.json().catch(() => null))?.error
    if (res.status === 401 && e?.code === 'signed_out') onSignedOut()
    throw new ApiError(res.status, e?.code ?? 'error', e?.message ?? 'The server did not answer correctly. Please try again.', e?.details)
  }
  return (opts.raw ? res : res.json()) as Promise<T>
}
export async function download(path: string) {
  const res = await api<Response>('GET', path, undefined, { raw: true })
  const url = URL.createObjectURL(await res.blob())
  const a = Object.assign(document.createElement('a'), { href: url, download: /filename="(.+?)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'export.csv' })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export const query = (p: Record<string, string | number | boolean | null | undefined>) => { const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString(); return q ? `?${q}` : '' }
