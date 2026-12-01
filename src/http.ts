/**
 * Talking to Prometheus, Alertmanager and Grafana: the address and
 * credentials of a source's profile made into a connection, and one request
 * with what can go wrong said in words a tile can show.
 *
 * Plain `fetch` rather than the SDK's `createHttp`: a PromQL error comes in
 * the body of a 400 or 422 (and the user must read it), a 503 is a query
 * that timed out (not a host to leave alone for a minute), and Grafana
 * answers with a picture.
 *
 * Secrets (a token, a password) live in the source's options and in the
 * headers of a connection, in this module's memory: never in data, logs or
 * error messages.
 */
import { t, type Localized } from '@kiosko/sdk';
import { L } from './i18n.ts';

export const VERSION = '0.1.0';
export const AGENT = `kiosko-plugin-metrics/${VERSION} Kiosko (+https://kioskolcd.dev)`;

/** How a source reaches its server. */
export interface Conn {
  /** `http://prometheus:9090`, `https://mimir.example.com/prometheus`: no trailing slash. */
  base: string;
  /** Authorization and tenant. */
  headers: Record<string, string>;
}

export interface ConnOptions {
  url: string;
  token: string;
  user: string;
  password: string;
  tenant?: string;
}

/** The options every source here has: where its server is, and how to log in. */
export function connectionOptions(o: { placeholder: string; label: Localized; help: Localized; token: Localized; tenant: boolean }) {
  return {
    url: t.string({ format: 'url', risk: 'network', placeholder: o.placeholder, label: o.label, help: o.help }),
    token: t.string({
      secret: true,
      label: L('Token', 'Token', 'Token', '令牌', '權杖'),
      help: o.token,
    }),
    user: t.string({
      advanced: true,
      label: L('User (basic auth)', 'Usuario (autenticación básica)', 'Benutzer (Basic Auth)', '用户名（基本认证）', '使用者名稱（基本驗證）'),
      help: L(
        'For a server behind a password (a reverse proxy, the server\'s own web config). With a token, the token is used.',
        'Para un servidor con contraseña (un proxy inverso, la configuración web del propio servidor). Si hay token, se usa el token.',
        'Für einen Server mit Passwort (ein Reverse-Proxy, die Web-Konfiguration des Servers). Mit Token wird das Token verwendet.',
        '用于有密码保护的服务器（反向代理、服务器自己的 Web 配置）。填了令牌时使用令牌。',
        '用於有密碼保護的伺服器（反向代理、伺服器本身的 Web 設定）。填了權杖時使用權杖。',
      ),
    }),
    password: t.string({
      secret: true,
      advanced: true,
      label: L('Password (basic auth)', 'Contraseña (autenticación básica)', 'Passwort (Basic Auth)', '密码（基本认证）', '密碼（基本驗證）'),
    }),
    ...(o.tenant
      ? {
          tenant: t.string({
            advanced: true,
            placeholder: 'team-a',
            label: L('Tenant (X-Scope-OrgID)', 'Tenant (X-Scope-OrgID)', 'Mandant (X-Scope-OrgID)', '租户（X-Scope-OrgID）', '租戶（X-Scope-OrgID）'),
            help: L(
              'Mimir, Cortex and Thanos with several tenants: sent as the X-Scope-OrgID header. Empty: none.',
              'Mimir, Cortex y Thanos con varios tenants: se envía en la cabecera X-Scope-OrgID. Vacío: ninguno.',
              'Mimir, Cortex und Thanos mit mehreren Mandanten: als Header X-Scope-OrgID gesendet. Leer: keiner.',
              '多租户的 Mimir、Cortex 和 Thanos：作为 X-Scope-OrgID 请求头发送。留空：不发送。',
              '多租戶的 Mimir、Cortex 與 Thanos：以 X-Scope-OrgID 標頭傳送。留空：不傳送。',
            ),
          }),
        }
      : {}),
  };
}

/**
 * The connection of a source's options, or undefined without an address.
 * A user and password written in the address (`http://me:pw@host`) become
 * basic auth: `fetch` refuses addresses with credentials. Pages and API
 * paths pasted with it (`/api/v1/query`, `/graph`, `/#/alerts`, a Grafana
 * dashboard's `/d/…`) are dropped.
 */
export function connOf(o: ConnOptions): Conn | undefined {
  let raw = o.url.trim();
  if (!raw) return undefined;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `http://${raw}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
  const user = o.user.trim() || decodeURIComponent(u.username);
  const password = o.password || decodeURIComponent(u.password);
  u.username = '';
  u.password = '';
  u.hash = '';
  u.search = '';
  const path = u.pathname
    .replace(/\/+$/, '')
    .replace(/\/(api\/v[12](\/.*)?|graph|alerts|(d|d-solo|dashboards|explore)(\/.*)?)$/i, '');
  const base = `${u.origin}${path}`;
  const headers: Record<string, string> = {};
  if (o.token.trim()) headers.Authorization = `Bearer ${o.token.trim()}`;
  else if (user) headers.Authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  if (o.tenant?.trim()) headers['X-Scope-OrgID'] = o.tenant.trim();
  return { base, headers };
}

/** `prometheus:9090`: a server named in messages, without its credentials. */
export const hostOf = (c: Pick<Conn, 'base'>): string => {
  try {
    return new URL(c.base).host;
  } catch {
    return c.base;
  }
};

/* Connections by handle ------------------------------------------------------------------- */

/**
 * A widget's `fetch` gets the data of the source it declares, for the
 * profile the user picked, but not that source's options: the address and
 * the token stay in the source. So the source keeps its connection here and
 * puts only a handle in its data (`prometheus:` for the default profile,
 * `prometheus:work`); the widget's `fetch` finds it with `connection()`.
 * Sources and fetches run in the same place (Kiosko's main thread, or the
 * plugin's own process when it is isolated), so they share this module.
 */
const conns = new Map<string, Conn>();

export function keep(kind: string, profile: string | undefined, conn: Conn | undefined): string {
  const handle = `${kind}:${profile ?? ''}`;
  if (conn) conns.set(handle, conn);
  else conns.delete(handle);
  return handle;
}

export const connection = (handle: string | undefined): Conn | undefined => (handle ? conns.get(handle) : undefined);

/* Requests -------------------------------------------------------------------------------- */

/** What went wrong, so the tile can say it in the user's words. */
export type Problem = 'network' | 'timeout' | 'auth' | 'notfound' | 'query' | 'server' | 'toobig' | 'answer';

export class ApiError extends Error {
  readonly problem: Problem;
  readonly status?: number;
  constructor(problem: Problem, message: string, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.problem = problem;
    if (status !== undefined) this.status = status;
  }
}

export interface Req {
  method?: 'GET' | 'POST';
  /** Sent as a form (POST) or in the address (GET); a list repeats the key. */
  params?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  /** Larger answers are refused: a query that returns a million series must not fill the memory. */
  maxBytes: number;
  accept?: string;
  /** `manual`: a redirect is an answer (Grafana sends a request without a valid token to its login page). */
  redirect?: 'follow' | 'manual';
}

export interface Answer {
  status: number;
  type: string;
  body: Buffer;
}

export type Fetch = typeof fetch;

function encode(params: Req['params']): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) s.append(k, x);
  }
  return s.toString();
}

/** The body, or an error as soon as it passes `max` bytes (without reading the rest). */
async function limited(res: Response, max: number, where: string): Promise<Buffer> {
  const tooBig = () => new ApiError('toobig', `the answer of ${where} is larger than ${Math.round(max / 1024)} KB`);
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw tooBig();
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw tooBig();
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/** What a failed answer says about itself: Prometheus' and Alertmanager's `error`, Grafana's `message`, or its first line. */
export function errorText(body: Buffer, type: string): string {
  const text = body.subarray(0, 4096).toString('utf8').trim();
  if (/json/i.test(type) || /^[{[]/.test(text)) {
    try {
      const j = JSON.parse(text) as unknown;
      // Alertmanager answers a bad request with a JSON string.
      if (typeof j === 'string') return j.slice(0, 300);
      const o = (j && typeof j === 'object' ? j : {}) as { error?: unknown; message?: unknown };
      const e = typeof o.error === 'string' ? o.error : typeof o.message === 'string' ? o.message : undefined;
      if (e) return e;
    } catch {
      /* not JSON after all */
    }
  }
  if (/html/i.test(type) || /^<(!doctype|html)/i.test(text)) return '';
  return text.split('\n')[0]!.slice(0, 200);
}

const CODES: Record<string, string> = {
  ECONNREFUSED: 'connection refused',
  ENOTFOUND: 'no such host',
  EAI_AGAIN: 'name lookup failed',
  EHOSTUNREACH: 'host unreachable',
  ENETUNREACH: 'network unreachable',
  ECONNRESET: 'connection reset',
  ETIMEDOUT: 'connection timed out',
  CERT_HAS_EXPIRED: 'its certificate has expired',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'its certificate is self-signed',
  SELF_SIGNED_CERT_IN_CHAIN: 'its certificate is self-signed',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'its certificate cannot be verified',
  ERR_TLS_CERT_ALTNAME_INVALID: 'its certificate is for another name',
};

/** Why `fetch` itself failed, in a few words (its own message is only "fetch failed"). */
function networkError(err: unknown, where: string, signal: AbortSignal | undefined): ApiError {
  if (signal?.aborted || (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'))) return new ApiError('timeout', `${where} took too long to answer`);
  const cause = err instanceof Error ? (err.cause as { code?: string; message?: string } | undefined) : undefined;
  const code = cause?.code ?? (err as { code?: string } | undefined)?.code;
  const why = (code && CODES[code]) ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
  return new ApiError('network', `cannot reach ${where}: ${why}`);
}

/**
 * One request to `path` under the connection's address. Throws an
 * `ApiError` for anything but a 2xx answer, with the server's own words
 * when it gives them.
 */
export async function call(conn: Conn, path: string, req: Req, doFetch: Fetch = fetch): Promise<Answer> {
  const method = req.method ?? 'GET';
  const query = encode(req.params);
  const url = `${conn.base}${path}${method === 'GET' && query ? `?${query}` : ''}`;
  const where = hostOf(conn);
  const headers: Record<string, string> = { 'User-Agent': AGENT, Accept: req.accept ?? 'application/json', ...conn.headers };
  if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded';
  let res: Response;
  try {
    res = await doFetch(url, { method, headers, redirect: req.redirect ?? 'follow', ...(method === 'POST' ? { body: query } : {}), ...(req.signal ? { signal: req.signal } : {}) });
  } catch (err) {
    throw networkError(err, where, req.signal);
  }
  const type = res.headers.get('content-type') ?? '';
  let body: Buffer;
  try {
    body = await limited(res, req.maxBytes, where);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw networkError(err, where, req.signal);
  }
  if (res.ok) return { status: res.status, type, body };
  const said = errorText(body, type);
  const status = res.status;
  if (status >= 300 && status < 400) {
    const to = res.headers.get('location') ?? '';
    if (/login/i.test(to)) throw new ApiError('auth', `${where} asked to log in (HTTP ${status}): check the token`, status);
    throw new ApiError('server', `${where} sent elsewhere (HTTP ${status}): check the address`, status);
  }
  if (status === 401 || status === 403) throw new ApiError('auth', `${where} refused the credentials (HTTP ${status})${said ? `: ${said}` : ''}`, status);
  if (status === 404) throw new ApiError('notfound', `nothing at ${path} on ${where} (HTTP 404): check the address`, status);
  if (status === 400 || status === 422) throw new ApiError('query', said || `HTTP ${status} from ${where}`, status);
  if (status === 503 && /timeout|timed out|deadline/i.test(said)) throw new ApiError('timeout', said, status);
  throw new ApiError('server', `HTTP ${status} from ${where}${said ? `: ${said}` : ''}`, status);
}

/** A JSON answer, parsed. */
export async function callJson<T = unknown>(conn: Conn, path: string, req: Req, doFetch?: Fetch): Promise<T> {
  const a = await call(conn, path, req, doFetch);
  try {
    return JSON.parse(a.body.toString('utf8')) as T;
  } catch {
    throw new ApiError('answer', `${hostOf(conn)} did not answer JSON at ${path}: is this the right address?`);
  }
}

/** An error as data a tile can paint: which kind, and the detail in the server's words. */
export interface Failure {
  problem: Problem;
  detail: string;
}

export function failureOf(err: unknown): Failure {
  if (err instanceof ApiError) return { problem: err.problem, detail: err.message };
  return { problem: 'server', detail: err instanceof Error ? err.message : String(err) };
}
