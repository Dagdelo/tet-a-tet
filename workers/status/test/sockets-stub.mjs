// Tests install globalThis.__connect to fake TLS sockets.
export function connect(addr, opts) {
  return globalThis.__connect(addr, opts);
}
