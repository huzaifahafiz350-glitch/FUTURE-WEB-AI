import type { Feature, OrgPermission, PlatformPermission } from '@fwai/shared'
import { LoadingScreen, useUi } from '@fwai/ui'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { io } from 'socket.io-client'
import { api, ApiError, setCsrf, setOrg, whenSignedOut } from './api.ts'

export type Org = { id: string; name: string; slug: string; status: string; role: string; roleName: string; permissions: string[] }
export type Me = { csrf: string; user: { id: string; email: string; fullName: string; phone: string; deletionRequestedAt: string | null }; platform: { role: { key: string; name: string }; permissions: string[] } | null; organizations: Org[] }
export type Branding = { name: string; primaryColor: string | null; loginHeadline: string | null; loginText: string | null; supportEmail: string | null; logo: string | null; favicon: string | null } | null
type Session = { me: Me | null; org: Org | null; branding: Branding; switchOrg: (id: string) => void; reload: () => Promise<unknown>; /** After a login: forget what an earlier person loaded. */ signedIn: () => Promise<unknown>; can: (p: OrgPermission) => boolean; canAdmin: (...p: PlatformPermission[]) => boolean }
const Ctx = createContext<Session>(null!)
export const useSession = () => useContext(Ctx)

/** Black or white, whichever is easier to read on a customer's own brand colour. */
const inkFor = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }); const l = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; return (l + 0.05) / 0.053 > 1.05 / (l + 0.05) ? '#0b0b0a' : '#ffffff' }
export function applyBranding(b: Branding) {
  const s = document.documentElement.style
  if (b?.primaryColor) { s.setProperty('--brand', b.primaryColor); s.setProperty('--brand-ink', inkFor(b.primaryColor)) } else { s.removeProperty('--brand'); s.removeProperty('--brand-ink') }
  document.getElementById('favicon')?.setAttribute('href', b?.favicon ?? '/favicon.svg')
  document.title = b?.name ?? 'Future Web AI'
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [orgId, setOrgId] = useState(() => localStorage.getItem('fwai-org') ?? '')
  const me = useQuery({ queryKey: ['me'], queryFn: async () => { try { const m = await api<Me>('GET', '/auth/me'); setCsrf(m.csrf); return m } catch (e) { if (e instanceof ApiError && e.status === 401) return null; throw e } }, staleTime: 60_000, retry: false })
  const org = me.data?.organizations.find((o) => o.id === orgId) ?? me.data?.organizations[0] ?? null
  setOrg(org?.id ?? '')
  const slug = org?.slug ?? new URLSearchParams(location.search).get('workspace') ?? ''
  const branding = useQuery({ queryKey: ['branding', slug], queryFn: () => api<{ branding: Branding }>('GET', `/public/branding?${slug ? `workspace=${encodeURIComponent(slug)}` : `host=${encodeURIComponent(location.host)}`}`), staleTime: 300_000, enabled: !me.isPending })
  const brand = branding.data?.branding ?? null
  const isAdmin = location.pathname.startsWith('/admin')
  useEffect(() => { applyBranding(isAdmin ? null : brand) }, [brand, isAdmin])
  useEffect(() => { whenSignedOut(() => qc.setQueryData(['me'], null)) }, [qc])

  // Live updates: the server says what changed, and the matching lists load again.
  const id = org?.id
  useEffect(() => {
    if (!id) return
    const socket = io({ auth: { organizationId: id }, transports: ['websocket', 'polling'] })
    const map: Record<string, string[]> = { message: ['/conversations', '/overview'], conversation: ['/conversations', '/overview'], connection: ['/connections', '/overview'], notification: ['/notifications'], usage: ['/usage', '/billing', '/overview'] }
    socket.on('change', (e: { type: string }) => { for (const p of map[e.type] ?? []) void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === id && String(q.queryKey[1]).startsWith(p) }) })
    // Anything that happened while the line was down.
    socket.io.on('reconnect', () => void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === id }))
    return () => { socket.close() }
  }, [id, qc])

  const value = useMemo<Session>(() => ({
    me: me.data ?? null, org, branding: brand, reload: () => qc.invalidateQueries({ queryKey: ['me'] }),
    signedIn: () => { qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' }); return qc.invalidateQueries({ queryKey: ['me'] }) },
    switchOrg: (v) => { localStorage.setItem('fwai-org', v); setOrgId(v) },
    can: (p) => !!org?.permissions.includes(p), canAdmin: (...p) => p.some((x) => me.data?.platform?.permissions.includes(x)),
  }), [me.data, org, brand, qc])
  if (me.isPending) return <LoadingScreen label="Opening Future Web AI" />
  if (me.isError) return <LoadingScreen label={(me.error as Error).message} />
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** Reads from the API. The workspace is part of the key, so switching workspaces can never show the old one's data. */
export function useApi<T>(path: string | null, opts: { every?: number; keep?: boolean } = {}) {
  const { org } = useSession()
  const scope = path?.startsWith('/admin') || path?.startsWith('/auth') || path?.startsWith('/public') ? 'platform' : (org?.id ?? '')
  return useQuery({ queryKey: [scope, path], queryFn: () => api<T>('GET', path!), enabled: !!path && !!scope, refetchInterval: opts.every, placeholderData: opts.keep === false ? undefined : keepPreviousDataFor(scope), retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500) })
}
const keepPreviousDataFor = (scope: string) => (prev: unknown, q?: { queryKey: readonly unknown[] }) => (q?.queryKey[0] === scope && prev ? (keepPreviousData as (v: unknown) => unknown)(prev) : undefined) as never

/** Changes something, shows the result, and loads the lists that start with one of `refresh` again. */
export function useSend<T = unknown>(refresh: string[] = [], opts: { ok?: string; quiet?: boolean } = {}) {
  const qc = useQueryClient(), { toast } = useUi()
  return useMutation({
    mutationFn: ({ method = 'POST', path, body }: { method?: string; path: string; body?: unknown }) => api<T>(method, path, body),
    onSuccess: async () => { if (opts.ok) toast(opts.ok); await qc.invalidateQueries({ predicate: (q) => refresh.some((p) => String(q.queryKey[1]).startsWith(p)) }) },
    onError: (e) => { if (!opts.quiet) toast(e.message, 'bad') },
  })
}
export const useFeatures = () => useApi<{ features: Partial<Record<Feature, boolean>>; plan: { id: string; key: string; name: string }; expiresAt: string | null; metrics: { metric: string; label: string; used: number; limit: number }[] }>('/usage')
