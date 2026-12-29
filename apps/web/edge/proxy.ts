/** Settings of the Pages project: API_ORIGIN (https address of the API) and the secret EDGE_PROXY_SECRET. */
type Context = { request: Request; env: { API_ORIGIN?: string; EDGE_PROXY_SECRET?: string } }

/**
 * Sends /api and /socket.io to the Node API, so that the browser only talks to one address
 * and the login cookie stays first-party. No answer is stored and no secret reaches the browser.
 */
export async function proxy({ request, env }: Context): Promise<Response> {
  if (!env.API_ORIGIN || !env.EDGE_PROXY_SECRET) return Response.json({ error: { code: 'not_configured', message: 'The server address is not set up yet' } }, { status: 503 })
  const url = new URL(request.url)
  const headers = new Headers(request.headers)
  for (const name of [...headers.keys()]) if (name.startsWith('x-fwai-') || name.startsWith('x-forwarded-')) headers.delete(name)
  headers.set('x-fwai-client-ip', request.headers.get('cf-connecting-ip') ?? '')
  headers.set('x-fwai-edge-secret', env.EDGE_PROXY_SECRET)
  try {
    return await fetch(new Request(new URL(url.pathname + url.search, env.API_ORIGIN), { method: request.method, headers, body: request.body, redirect: 'manual' }))
  } catch {
    return Response.json({ error: { code: 'unavailable', message: 'The server cannot be reached. Try again in a moment.' } }, { status: 502 })
  }
}
