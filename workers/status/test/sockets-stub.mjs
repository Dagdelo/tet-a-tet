// Tests install globalThis.__connect to fake TLS sockets, and globalThis.__connectSsh for the plain TCP probe on port 22.
export function connect(addr, opts) {
  if (addr.port === 22 && globalThis.__connectSsh) return globalThis.__connectSsh(addr, opts);
  return globalThis.__connect(addr, opts);
}
