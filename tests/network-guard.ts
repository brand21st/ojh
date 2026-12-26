/**
 * No test may reach the network: a page address like localhost:3000 can be a dev server on production data.
 * Every request a test did not stub is refused before it connects, and fails the test even where the app
 * swallows the error. The one exception is a loopback server the test process itself listens on, never port 3000.
 * A child process a test starts is not covered.
 */
import net from "node:net";
import { afterAll, afterEach } from "vitest";

const NEVER = 3000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const ownPorts = new Set<number>();
let refused: Error[] = [];

const isOwn = (host: string, port: number) => LOOPBACK.has(host) && port !== NEVER && ownPorts.has(port);

function refuse(method: string, address: string) {
  const error = new Error(`Blocked network request: ${method} ${address}. Tests must not reach the network, so stub this request.`);
  refused.push(error);
  return error;
}

/** The refused requests so far, which then no longer fail the test. */
export function takeRefused() {
  const taken = refused;
  refused = [];
  return taken;
}

function check(method: string, address: string) {
  const url = URL.canParse(address) ? new URL(address) : null;
  if (url && ["data:", "blob:"].includes(url.protocol)) return;
  if (url && isOwn(url.hostname, Number(url.port))) return;
  throw refuse(method, address);
}

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
  let port: number | undefined;
  this.once("listening", () => {
    const address = this.address();
    if (address && typeof address === "object") ownPorts.add((port = address.port));
  });
  this.once("close", () => port && ownPorts.delete(port));
  return Reflect.apply(listen, this, args);
} as typeof listen;

type Target = { host?: string; port?: number | string; path?: string | null; method?: string; protocol?: string; href?: string; pathname?: string };
// Everything in Node ends here: fetch, http, https, database drivers and web sockets.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const target: Target = first && typeof first === "object" ? first : { port: first as number, host: typeof args[1] === "string" ? args[1] : undefined };
  const host = target.host || "localhost";
  if (target.port !== undefined && isOwn(host, Number(target.port))) return Reflect.apply(connect, this, args);
  const http = target.protocol?.startsWith("http");
  const place = target.port === undefined ? String(target.path) : `${host}:${target.port}`;
  const error = refuse(target.method ?? (http ? "GET" : "CONNECT"), target.href ?? (http ? `${target.protocol}//${place}${target.pathname ?? ""}` : place));
  // Later, as a real failure would come: node:tls still sets up the socket after this returns.
  process.nextTick(() => this.destroy(error));
  return this;
} as typeof connect;

type Intercepted = { request: { method: string; url: string } };
const { happyDOM } = globalThis as { happyDOM?: { settings: { fetch: { interceptor: unknown } } } };
if (happyDOM) {
  // Its fetch and XMLHttpRequest pass here. A synchronous XMLHttpRequest connects from a child process.
  const before = ({ request }: Intercepted) => check(request.method, request.url);
  happyDOM.settings.fetch.interceptor = { beforeAsyncRequest: async (sent: Intercepted) => before(sent), beforeSyncRequest: before };
  // It would fetch and drop the promise, so the refusal would surface outside the test that caused it.
  Navigator.prototype.sendBeacon = (address) => {
    refuse("POST", new URL(address, window.location.href).href);
    return false;
  };
} else {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null;
    check(init?.method ?? request?.method ?? "GET", request?.url ?? String(input));
    return realFetch(input, init);
  };
}

function failIfRefused() {
  const [first, ...others] = takeRefused();
  if (!first) return;
  for (const other of others) first.message += `\n${other.message}`;
  throw first;
}
// Registered before the test's own hooks, so it runs after them and sees what their clean-up sent.
afterEach(failIfRefused);
afterAll(failIfRefused);
