/**
 * Fakes for the tests: the answers recorded from real servers
 * (src/fixtures, see scripts/capture-fixtures.ts) served by a `fetch` that
 * also keeps what was asked.
 */
import { readFileSync } from 'node:fs';
import type { Fetch } from './http.ts';

export const fixtureBytes = (name: string): Buffer => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
export const fixture = (name: string): string => fixtureBytes(name).toString('utf8');
export const fixtureJson = <T = unknown>(name: string): T => JSON.parse(fixture(name)) as T;

/** The failed answers recorded: status, content type and body. */
export const ERRORS = fixtureJson<Record<string, { status: number; contentType: string; body: string }>>('errors.json');

/** A recorded answer as a `Response`. */
export function answer(body: string | Buffer, status = 200, contentType = 'application/json', headers: Record<string, string> = {}): Response {
  return new Response(status === 204 || status === 304 ? null : new Uint8Array(typeof body === 'string' ? Buffer.from(body) : body), { status, headers: { 'content-type': contentType, ...headers } });
}

/** A recorded failure (errors.json) as a `Response`. */
export function failed(name: string, headers: Record<string, string> = {}): Response {
  const e = ERRORS[name];
  if (!e) throw new Error(`no recorded error ${name}`);
  return answer(e.body, e.status, e.contentType, headers);
}

export interface Asked {
  url: URL;
  method: string;
  headers: Record<string, string>;
  /** The form of a POST. */
  form: URLSearchParams;
}

/** A `fetch` answering with `reply` (a Response, or what throws), recording each request. */
export function fakeFetch(reply: (a: Asked) => Response | Promise<Response>) {
  const asked: Asked[] = [];
  const fetch: Fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const a: Asked = { url, method: init?.method ?? 'GET', headers, form: new URLSearchParams(typeof init?.body === 'string' ? init.body : '') };
    asked.push(a);
    if (init?.signal?.aborted) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    return reply(a);
  };
  return { fetch, asked };
}

/** What `fetch` throws when nothing listens: `TypeError: fetch failed` with the system's code as its cause. */
export const refused = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), { code: 'ECONNREFUSED' }) });
