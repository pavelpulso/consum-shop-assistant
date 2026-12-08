import { CHAT_PAGE } from './ui.ts';
import type { Env } from './shopper.ts';

export { ShopperDO } from './shopper.ts';

const USER_RE = /^[a-z0-9_-]{1,40}$/i;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/index.html') return new Response(CHAT_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } });

    const parts = url.pathname.split('/').filter(Boolean);
    const [area, user, ...rest] = parts;
    if (!['api', 'traces'].includes(area) || !user || !USER_RE.test(user)) return json({ error: 'not found' }, 404);
    if (env.DEMO_TOKEN && request.headers.get('authorization') !== `Bearer ${env.DEMO_TOKEN}` && url.searchParams.get('token') !== env.DEMO_TOKEN) return json({ error: 'unauthorized' }, 401);

    if (request.method === 'POST' && env.SEND_LIMITER) {
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (!(await env.SEND_LIMITER.limit({ key: ip })).success) return json({ error: 'rate limit: try again in a minute' }, 429);
    }

    const shopper = env.SHOPPER.get(env.SHOPPER.idFromName(user));
    if (area === 'traces') return new Response(await shopper.traces(), { headers: { 'content-type': 'text/html; charset=utf-8' } });

    const body = request.method === 'POST' ? ((await request.json().catch(() => ({}))) as Record<string, unknown>) : {};
    const route = `${request.method} ${rest.map((p, i) => (i % 2 === 1 ? ':id' : p)).join('/')}`;
    try {
      switch (route) {
        case 'GET state': return json(await shopper.state());
        case 'POST sessions': return json({ session_id: await shopper.startSession() });
        case 'POST sessions/:id/messages': {
          if (typeof body.text !== 'string' || !body.text.trim()) return json({ error: 'text required' }, 400);
          return json(await shopper.send(rest[1], body.text.slice(0, 4000)));
        }
        case 'POST runs/:id/confirm': return json(await shopper.confirm(rest[1], body.approve === true));
        case 'POST reset': {
          await shopper.reset();
          return json({ ok: true });
        }
        default: return json({ error: `no route ${route}` }, 404);
      }
    } catch (e) {
      return json({ error: (e as Error).message }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
