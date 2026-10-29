// tetatet-status (D21): the status page for chat.tetatet.example at status.tetatet.example.
// One module Worker, one D1 binding (DB), a cron every minute. deploy.sh uploads it with the Cloudflare API (no wrangler).
// Secrets: HEARTBEAT_TOKEN_HASH and ADMIN_TOKEN_HASH (sha256 hex of the bearer tokens), NTFY_TOPIC, HC_PING_URL,
// HC_API_KEY_READONLY, and ORIGIN_HEADER only if Cloudflare ever stops adding X-Tetatet-Origin to our subrequests.
// SECURITY-PLAN P0.1: a private SSH probe of the VPS address, alerted on ntfy, never on the public page.
import { connect } from "cloudflare:sockets";

export const CHAT = "https://chat.tetatet.example";
export const SELF = "https://status.tetatet.example";
const SITE = "https://tetatet.example";
const TURN_HOST = "turn.tetatet.example";
const NTFY_URL = "https://ntfy.sh/";
const HC_API = "https://healthchecks.io/api/v3/checks/";
const OFFSET = -3 * 3600e3; // America/Sao_Paulo is UTC-3 all year (no DST since 2019)
const MIN = 60e3;
const DAY = 86400e3;
const STALE_MS = 3 * MIN; // a summary older than this renders as "monitoring delayed"
const HB_STALE_MS = 15 * MIN; // health.sh pushes every 5 minutes
const HC_STALE_MS = 15 * MIN; // Healthchecks.io is read every 5 ticks; older statuses count as unknown
const DAY_CAP = 60; // ntfy messages per local day (P6); urgent ones and the hourly summary of capped ones go out anyway
const URGENT = 5; // ntfy priority of "chat or gateway down": never capped
const HOUR = 60 * MIN;
const DAMP_MS = 15 * MIN; // after an alert about a component, its next change waits this long (flap damping)
const VOICE_DOWN_AFTER = 5; // failed ticks before Voz goes down (3 for the others) until the TURN probe has a clean record
const STUN_OPEN_MS = 3000; // W1.1: 3 s to open the TLS connection, 2 s for the Binding Success
const STUN_REPLY_MS = 2000;
// P0.1: TCP 22 on the VPS address itself, not a name behind Cloudflare. SSH up with chat down is an app failure;
// both down points at the host or a null route. 3 s to open, 2 s for the "SSH-" banner. The probe closes after the
// banner without sending anything: fail2ban's sshd filter in its default "normal" mode does not count that.
const SSH_HOST = "192.0.2.10";
const SSH_OPEN_MS = 3000;
const SSH_BANNER_MS = 2000;
const HB_KEYS = ["edge", "containers", "disk", "memory", "certs", "backup", "r2", "database"];
const HC_SLUGS = ["tetatet-vps-health", "tetatet-backup", "tetatet-status-worker"];

export const COMPONENTS = [
  { id: "chat", name: "Chat (web e API)", desc: "O site e a API do chat respondem." },
  { id: "gateway", name: "Mensagens ao vivo", desc: "A conexão em tempo real, que entrega as mensagens, abre." },
  { id: "voice", name: "Voz", desc: "O servidor de voz (TURN) aceita conexões nas portas 5349 e 443." },
  { id: "media", name: "Mídia", desc: "O serviço de anexos e imagens responde." },
  { id: "server", name: "Servidor", desc: "O servidor manda um relatório a cada 5 minutos: containers, disco, memória, certificados e backup." },
];
// Private components: probed, kept in state and alerted on ntfy, but never in the summary, samples, history or incidents.
export const PRIVATE = [{ id: "ssh", name: "SSH do servidor" }];
const NAME = Object.fromEntries([...COMPONENTS, ...PRIVATE].map((c) => [c.id, c.name]));
const CODE = { ok: "o", degraded: "d", down: "x", unknown: "u" };
const LABEL = { ok: "Operacional", degraded: "Instável", down: "Fora do ar", unknown: "Sem dados" };
const INSTATUS_COMP = { ok: "OPERATIONAL", degraded: "DEGRADEDPERFORMANCE", down: "MAJOROUTAGE", unknown: "UNKNOWN" };
const INCIDENT_STATUS = { investigating: "Investigando", identified: "Causa identificada", monitoring: "Monitorando", resolved: "Resolvido" };
const IMPACTS = ["DEGRADEDPERFORMANCE", "PARTIALOUTAGE", "MAJOROUTAGE"];
const SEV = { unknown: 0, ok: 0, degraded: 1, down: 2 };

// ---------- time and text helpers ----------
const pad = (n) => String(n).padStart(2, "0");
export const dayKey = (ms) => new Date(ms + OFFSET).toISOString().slice(0, 10);
const dayStart = (key) => Date.parse(key + "T00:00:00Z") - OFFSET;
function fmt(ms) {
  const d = new Date(ms + OFFSET);
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)} às ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
const fmtDay = (key) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;
function dur(minutes) {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const names = (ids) => ids.map((i) => NAME[i] || i).join(", ");

async function sha256hex(text) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}
function sameHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
async function authed(req, hash) {
  const h = req.headers.get("Authorization") || "";
  if (!hash || !h.startsWith("Bearer ") || h.length > 300) return false;
  return sameHex(await sha256hex(h.slice(7)), String(hash).trim().toLowerCase());
}

// ---------- probes: each one stops its own work when its deadline aborts ----------
function probe(ms, run) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("timeout")), ms);
  const aborted = new Promise((_, reject) => ac.signal.addEventListener("abort", () => reject(ac.signal.reason)));
  const t0 = Date.now();
  return Promise.race([run(ac.signal), aborted])
    .then(() => ({ ok: true, ms: Date.now() - t0 }))
    .catch((e) => ({ ok: false, ms: Date.now() - t0, err: String((e && e.message) || e).slice(0, 80) }))
    .finally(() => {
      clearTimeout(timer);
      ac.abort(new Error("done"));
    });
}
const hdrs = (env) => ({ "User-Agent": "tetatet-status", ...(env.ORIGIN_HEADER ? { "X-Tetatet-Origin": env.ORIGIN_HEADER } : {}) });
const http = (env, path) => async (signal) => {
  const r = await fetch(CHAT + path, { headers: hdrs(env), signal, redirect: "manual", cache: "no-store" });
  await r.body?.cancel();
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
};
// The gateway is "up" when it upgrades and sends op 10 (hello). That proves it connects, not that it delivers messages.
const gateway = (env) => async (signal) => {
  const r = await fetch(CHAT + "/gateway?v=1&encoding=json", { headers: { ...hdrs(env), Upgrade: "websocket" }, signal });
  const ws = r.webSocket;
  if (r.status !== 101 || !ws) {
    await r.body?.cancel?.();
    throw new Error(`upgrade HTTP ${r.status}`);
  }
  ws.accept();
  try {
    await new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("no hello")));
      ws.addEventListener("message", (ev) => {
        let p;
        try {
          p = JSON.parse(typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data));
        } catch {
          return reject(new Error("frame is not JSON"));
        }
        if (p && p.op === 10) resolve();
      });
      ws.addEventListener("close", (ev) => reject(new Error(`closed ${ev.code}`)));
      ws.addEventListener("error", () => reject(new Error("socket error")));
    });
  } finally {
    try {
      ws.close(1000, "status probe");
    } catch {}
  }
};
// One phase of a probe: rejects with "<name>: timeout" after ms, and prefixes the phase to any other error.
function phase(name, ms, p) {
  let timer;
  const t = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${name}: timeout`)), ms)));
  return Promise.race([p.catch((e) => { throw new Error(`${name}: ${(e && e.message) || e}`); }), t]).finally(() => clearTimeout(timer));
}
// TURN reachability: TLS to turn.tetatet.example, one STUN Binding Request, expect a Binding Success with our
// transaction id. No UDP from Workers; health.sh checks the TURN cert, and E4 proved the relay.
// Phases (W1.1): "open" gets 3 s, "reply" (write and read) 2 s; err names the phase that failed.
const stun = (port) => async (signal) => {
  const sock = connect({ hostname: TURN_HOST, port }, { secureTransport: "on" });
  const stop = () => sock.close().catch(() => {});
  signal.addEventListener("abort", stop);
  try {
    await phase("open", STUN_OPEN_MS, sock.opened);
    const tid = crypto.getRandomValues(new Uint8Array(12));
    const req = new Uint8Array(20);
    const v = new DataView(req.buffer);
    v.setUint16(0, 0x0001);
    v.setUint32(4, 0x2112a442);
    req.set(tid, 8);
    const buf = await phase("reply", STUN_REPLY_MS, (async () => {
      const w = sock.writable.getWriter();
      await w.write(req);
      w.releaseLock();
      const rd = sock.readable.getReader();
      let b = new Uint8Array(0);
      while (b.length < 20) {
        const { value, done } = await rd.read();
        if (done) throw new Error("closed before reply");
        const n = new Uint8Array(b.length + value.length);
        n.set(b);
        n.set(value, b.length);
        b = n;
      }
      rd.releaseLock();
      return b;
    })());
    if (buf[0] !== 0x01 || buf[1] !== 0x01) throw new Error("reply: not a binding success");
    for (let i = 0; i < 12; i++) if (buf[8 + i] !== tid[i]) throw new Error("reply: transaction id mismatch");
  } finally {
    signal.removeEventListener("abort", stop);
    // not awaited: close() on a socket that never opened can hang, and awaiting it hid the phase error behind the outer timeout
    stop();
  }
};
// P0.1: plain TCP to the VPS on 22; up when the server sends its "SSH-" identification line.
const ssh = () => async (signal) => {
  const sock = connect({ hostname: SSH_HOST, port: 22 });
  const stop = () => sock.close().catch(() => {});
  signal.addEventListener("abort", stop);
  try {
    await phase("open", SSH_OPEN_MS, sock.opened);
    const head = await phase("banner", SSH_BANNER_MS, (async () => {
      const rd = sock.readable.getReader();
      const dec = new TextDecoder();
      let b = "";
      while (b.length < 4) {
        const { value, done } = await rd.read();
        if (done) throw new Error("closed before banner");
        b += dec.decode(value, { stream: true });
      }
      rd.releaseLock();
      return b;
    })());
    if (!head.startsWith("SSH-")) throw new Error("banner: not SSH");
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
};
async function readHc(env) {
  const r = await fetch(HC_API, { headers: { "X-Api-Key": env.HC_API_KEY_READONLY }, signal: AbortSignal.timeout(5000) });
  if (!r.ok) {
    await r.body?.cancel();
    throw new Error(`healthchecks HTTP ${r.status}`);
  }
  const out = {};
  for (const c of (await r.json()).checks || []) if (HC_SLUGS.includes(c.slug)) out[c.slug] = String(c.status);
  return out;
}

// ---------- state machine: down after 3 failed ticks (Voz: 5), up after 2 passing, degraded after 3 slow ----------
export function step(prev, raw, tick, downAfter = 3) {
  const s = prev ? { ...prev } : { status: "unknown", since: tick, fails: 0, passes: 0, slows: 0, oks: 0 };
  if (raw === "fail") Object.assign(s, { fails: s.fails + 1, passes: 0, slows: 0, oks: 0 });
  else if (raw === "slow") Object.assign(s, { fails: 0, passes: s.passes + 1, slows: s.slows + 1, oks: 0 });
  else Object.assign(s, { fails: 0, passes: s.passes + 1, slows: 0, oks: s.oks + 1 });
  let next = s.status;
  if (s.status === "unknown") next = raw === "fail" ? (s.fails >= downAfter ? "down" : "unknown") : raw === "slow" ? "degraded" : "ok";
  else if (s.status !== "down" && s.fails >= downAfter) next = "down";
  else if (s.status === "down" && s.passes >= 2) next = s.slows > 0 ? "degraded" : "ok";
  else if (s.status === "ok" && s.slows >= 3) next = "degraded";
  else if (s.status === "degraded" && s.oks >= 2) next = "ok";
  if (next !== s.status) Object.assign(s, { status: next, since: tick });
  return s;
}

// hcAt: when Healthchecks.io was last read (null when no read-only key is set). Statuses older than HC_STALE_MS are
// dropped, so a revoked key or an API outage can't keep old "up" values in effect.
export function verdicts(p, hb, hc, now, hcAt = null) {
  const slow = (r, ms) => r.ok && r.ms > ms;
  const raw = {};
  const why = [];
  const age = hb ? now - hb.received : Infinity;
  const hbc = age <= HB_STALE_MS ? JSON.parse(hb.components || "{}") : {};
  raw.chat = !p.web.ok || !p.api.ok ? "fail" : slow(p.web, 2000) || slow(p.api, 2000) ? "slow" : "ok";
  // The probes don't touch Postgres (Neon); health.sh runs a query every 5 minutes. A failed one makes Chat degraded.
  if (hbc.database === "fail") {
    why.push("o banco de dados (Neon) não respondeu ao health.sh");
    if (raw.chat === "ok") raw.chat = "slow";
  }
  raw.gateway = !p.gateway.ok ? "fail" : p.gateway.ms > 2500 ? "slow" : "ok";
  raw.voice = !p.turn5349.ok && !p.turn443.ok ? "fail" : !p.turn5349.ok || !p.turn443.ok || slow(p.turn5349, 2000) || slow(p.turn443, 2000) ? "slow" : "ok";
  raw.media = !p.media.ok ? "fail" : p.media.ms > 2000 ? "slow" : "ok";
  // Server: the VPS heartbeat plus Healthchecks.io. A missing heartbeat alone is "degraded" (the push may be what broke);
  // with chat and gateway failing too, the host is down.
  if (age > HB_STALE_MS) why.push(hb ? `sem relatório do servidor há ${dur(age / MIN)}` : "nenhum relatório do servidor recebido");
  else if (!hb.ok) why.push(`health.sh falhou: ${Object.keys(hbc).filter((k) => hbc[k] === "fail").join(", ") || "outro teste"}`);
  if (hcAt != null && now - hcAt > HC_STALE_MS) {
    why.push(hcAt ? `Healthchecks.io sem leitura há ${dur((now - hcAt) / MIN)}` : "Healthchecks.io ainda não foi lido");
    hc = {};
  }
  if (hc["tetatet-vps-health"] === "down") why.push("Healthchecks.io: tetatet-vps-health down");
  if (hc["tetatet-backup"] === "down") why.push("Healthchecks.io: tetatet-backup down (backup atrasado ou falhou)");
  raw.server = age > HB_STALE_MS && raw.chat === "fail" && raw.gateway === "fail" ? "fail" : why.length ? "slow" : "ok";
  return { raw, why };
}

function incidentShape(worst) {
  const ids = Object.keys(worst);
  const down = ids.filter((i) => worst[i] === "down");
  if (down.includes("chat") && down.includes("gateway")) return { title: "Servidor inacessível", impact: "MAJOROUTAGE" };
  if (down.length) return { title: `${names(down)}: fora do ar`, impact: "PARTIALOUTAGE" };
  return { title: `${names(ids)}: instabilidade`, impact: "DEGRADEDPERFORMANCE" };
}

// ---------- the cron tick ----------
export async function runTick(env, scheduledTime) {
  const DB = env.DB;
  const tick = Math.floor(scheduledTime / MIN);
  // Claim the tick: a duplicate run for the same minute changes nothing and stops here.
  const claim = await DB.prepare("INSERT INTO samples (tick, s) VALUES (?, NULL) ON CONFLICT (tick) DO NOTHING").bind(tick).run();
  if (!claim.meta.changes) return { tick, skipped: "duplicate" };
  const cur = await DB.prepare("SELECT last_tick, state FROM current WHERE id = 1").first();
  if (cur && cur.last_tick >= tick) return { tick, skipped: "out of order" };
  const prev = cur ? JSON.parse(cur.state) : { comps: {}, hc: {} };
  const hb = await DB.prepare("SELECT t, received, ok, components, release FROM heartbeat WHERE id = 1").first();
  const wantHc = !!env.HC_API_KEY_READONLY && (tick % 5 === 0 || !prev.hcAt);
  const [web, api, media, gw, hcRes] = await Promise.all([
    probe(5000, http(env, "/_health")),
    probe(5000, http(env, "/api/_health")),
    probe(5000, http(env, "/media/_health")),
    probe(5000, gateway(env)),
    wantHc ? readHc(env).then((v) => ({ v }), (e) => ({ err: String(e.message || e).slice(0, 80) })) : null,
  ]);
  // TURN goes last and one port at a time, so its sockets never wait behind the 6 connections an invocation may hold.
  const t5349 = await probe(STUN_OPEN_MS + STUN_REPLY_MS + 500, stun(5349));
  const t443 = await probe(STUN_OPEN_MS + STUN_REPLY_MS + 500, stun(443));
  const sshP = await probe(SSH_OPEN_MS + SSH_BANNER_MS + 500, ssh());
  const probes = { web, api, media, gateway: gw, turn5349: t5349, turn443: t443, ssh: sshP };
  const now = Date.now();
  const hc = hcRes && hcRes.v ? hcRes.v : prev.hc || {};
  const hcAt = hcRes && hcRes.v ? now : prev.hcAt || 0;
  const { raw, why } = verdicts(probes, hb, hc, now, env.HC_API_KEY_READONLY ? hcAt : null);

  const comps = {};
  const changes = [];
  for (const { id } of COMPONENTS) {
    comps[id] = step(prev.comps[id], raw[id], tick, id === "voice" ? VOICE_DOWN_AFTER : 3);
    const from = prev.comps[id] ? prev.comps[id].status : "unknown";
    const to = comps[id].status;
    // unknown -> ok is just the first data; unknown -> degraded or down is a real finding (first deploy, D1 reset)
    if (to !== from && to !== "unknown" && !(from === "unknown" && to === "ok")) changes.push({ id, from, to });
  }
  raw.ssh = sshP.ok ? "ok" : "fail";
  for (const { id } of PRIVATE) comps[id] = step(prev.comps[id], raw[id], tick);

  const open = (await DB.prepare("SELECT id, title, impact, status, comps, auto, started, updated FROM incidents WHERE status != 'resolved'").all()).results;
  const stmts = [];
  let auto = open.find((i) => i.auto === 1);
  let incidentChanged = false;
  const bad = changes.filter((c) => SEV[c.to] > SEV[c.from]); // worse only: down -> degraded is a recovery step
  const better = changes.filter((c) => SEV[c.to] < SEV[c.from]);
  if (bad.length) {
    const worst = auto ? JSON.parse(auto.comps) : {};
    const added = [];
    for (const c of bad) {
      if (!worst[c.id]) added.push(c.id);
      if (worst[c.id] !== "down") worst[c.id] = c.to;
    }
    const shape = incidentShape(worst);
    if (auto) {
      stmts.push(DB.prepare("UPDATE incidents SET title = ?, impact = ?, comps = ?, updated = ? WHERE id = ?").bind(shape.title, shape.impact, JSON.stringify(worst), now, auto.id));
      stmts.push(DB.prepare("INSERT INTO incident_updates (incident, t, status, body) VALUES (?, ?, 'investigating', ?)").bind(auto.id, now,
        added.length ? `Também afetado: ${names(added)}.` : `Piorou: ${names(bad.map((c) => c.id))} agora ${bad.map((c) => LABEL[c.to].toLowerCase()).join(", ")}.`));
      auto = { ...auto, ...shape, comps: JSON.stringify(worst), updated: now };
    } else {
      auto = { id: tick, ...shape, status: "investigating", comps: JSON.stringify(worst), auto: 1, started: now, updated: now };
      stmts.push(DB.prepare("INSERT INTO incidents (id, title, impact, status, comps, auto, started, updated) VALUES (?, ?, ?, 'investigating', ?, 1, ?, ?) ON CONFLICT (id) DO NOTHING")
        .bind(tick, shape.title, shape.impact, auto.comps, now, now));
      stmts.push(DB.prepare("INSERT INTO incident_updates (incident, t, status, body) VALUES (?, ?, 'investigating', ?)").bind(tick, now,
        `A verificação automática detectou: ${bad.map((c) => `${NAME[c.id]} ${LABEL[c.to].toLowerCase()}`).join("; ")}.`));
    }
    incidentChanged = true;
  }
  if (auto && Object.keys(JSON.parse(auto.comps)).every((id) => comps[id].status === "ok")) {
    stmts.push(DB.prepare("UPDATE incidents SET status = 'resolved', resolved = ?, updated = ? WHERE id = ?").bind(now, now, auto.id));
    stmts.push(DB.prepare("INSERT INTO incident_updates (incident, t, status, body) VALUES (?, ?, 'resolved', ?)").bind(auto.id, now,
      `Normalizado. Duração: ${dur((now - auto.started) / MIN)}.`));
    auto = null;
    incidentChanged = true;
  } else if (auto) {
    const inInc = JSON.parse(auto.comps);
    const up = better.filter((c) => inInc[c.id]);
    if (up.length) {
      stmts.push(DB.prepare("INSERT INTO incident_updates (incident, t, status, body) VALUES (?, ?, 'monitoring', ?)").bind(auto.id, now,
        `Melhorou: ${up.map((c) => `${NAME[c.id]} agora ${LABEL[c.to].toLowerCase()}`).join(", ")}.`));
      incidentChanged = true;
    }
  }
  const openNow = [...open.filter((i) => i.auto !== 1), ...(auto ? [auto] : [])];

  // Alerts compare each component with the state its last alert reported, not with the previous tick. After an alert
  // about a component, its next one waits DAMP_MS and then reports the net change, so a flapping component sends at
  // most about 4 an hour instead of 2 per flap.
  const alerted = prev.alerted || Object.fromEntries(Object.entries(prev.comps).map(([id, s]) => [id, { status: s.status, at: 0, held: 0 }]));
  const lines = [];
  const at = tick * MIN; // the tick's scheduled minute, so a late run doesn't shift the window
  for (const { id } of [...COMPONENTS, ...PRIVATE]) {
    const a = alerted[id] || { status: "unknown", at: 0, held: 0 };
    const to = comps[id].status;
    if (comps[id].status !== (prev.comps[id] ? prev.comps[id].status : "unknown")) a.held++;
    alerted[id] = a;
    if (to === a.status || to === "unknown") continue;
    if (a.status === "unknown" && to === "ok") { Object.assign(a, { status: "ok", held: 0 }); continue; }
    if (at - a.at < DAMP_MS) continue;
    lines.push({ id, from: a.status, to, held: a.held, since: a.at });
    Object.assign(a, { status: to, at, held: 0 });
  }
  if (lines.length) {
    const down = lines.filter((c) => c.to === "down").map((c) => c.id);
    const worse = lines.some((c) => SEV[c.to] > SEV[c.from]);
    const urgent = down.includes("chat") || down.includes("gateway");
    const title = down.includes("chat") && down.includes("gateway") ? "tetatet: servidor inacessível"
      : down.length ? "tetatet: fora do ar" : worse ? "tetatet: instabilidade"
      : lines.every((c) => c.to === "ok") ? "tetatet: normalizado" : "tetatet: melhorou";
    const body = lines.map((c) => `${NAME[c.id]}: ${LABEL[c.to].toLowerCase()} (antes: ${LABEL[c.from].toLowerCase()})` +
      (c.held > 1 && c.since ? `, mudou ${c.held} vezes desde ${fmt(c.since)}` : ""));
    if (lines.some((c) => c.id === "server" || c.id === "chat") && why.length) body.push(`Servidor: ${why.join("; ")}`);
    if (down.includes("ssh")) body.push(comps.chat.status === "down" || comps.gateway.status === "down"
      ? "SSH e chat sem resposta: a VPS pode estar parada ou o IP bloqueado (null route). Veja o hPanel e o e-mail do provedor."
      : "SSH sem resposta, mas o chat responde: veja o sshd e o firewall pelo console do hPanel.");
    const priority = urgent ? URGENT : down.length ? 4 : 3;
    const tags = down.length ? "rotating_light" : worse ? "warning" : "white_check_mark";
    stmts.push(DB.prepare("INSERT INTO notifications (dedupe, title, body, priority, tags, created, next_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dedupe) DO NOTHING")
      .bind(`tick:${tick}`, title, body.join("\n"), priority, tags, now, now));
  }

  const summary = {
    updated: now,
    comps: COMPONENTS.map(({ id }) => ({ id, status: comps[id].status, since: comps[id].since * MIN })),
    incidents: openNow.map((i) => ({ id: i.id, title: i.title, impact: i.impact, status: i.status, comps: Object.keys(JSON.parse(i.comps)), started: i.started, updated: i.updated })),
  };
  const state = { comps, alerted, probes, raw, why, hc, hcAt, hcErr: hcRes ? hcRes.err || null : prev.hcErr || null, release: hb ? hb.release : null };
  stmts.push(DB.prepare("UPDATE samples SET s = ? WHERE tick = ?").bind(COMPONENTS.map(({ id }) => CODE[comps[id].status]).join(""), tick));
  stmts.push(DB.prepare(
    "INSERT INTO current (id, last_tick, updated, state, summary) VALUES (1, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET " +
    "last_tick = excluded.last_tick, updated = excluded.updated, state = excluded.state, summary = excluded.summary WHERE current.last_tick < excluded.last_tick",
  ).bind(tick, now, JSON.stringify(state), JSON.stringify(summary)));
  await DB.batch(stmts);

  if (tick % 10 === 0 || incidentChanged || !cur) {
    await recomputeDay(env, dayKey(now));
    if (new Date(now + OFFSET).getUTCHours() === 0 || !cur) await recomputeDay(env, dayKey(now - DAY));
    await rebuildHistory(env, now);
  }
  if (tick % 60 === 0) await prune(env, tick, now);
  await drainOutbox(env, Date.now()).catch(() => {});
  // dead-man switch: only a tick that collected and stored its results pings Healthchecks.io
  if (env.HC_PING_URL) await fetch(env.HC_PING_URL, { signal: AbortSignal.timeout(5000) }).then((r) => r.body?.cancel(), () => {});
  return { tick, raw, changes };
}

export async function recomputeDay(env, key) {
  const t0 = dayStart(key) / MIN;
  const rows = (await env.DB.prepare("SELECT s FROM samples WHERE tick >= ? AND tick < ?").bind(t0, t0 + 1440).all()).results;
  const counts = COMPONENTS.map(() => ({ o: 0, d: 0, x: 0, u: 0 }));
  for (const { s } of rows) COMPONENTS.forEach((_, i) => counts[i][(s && s[i]) || "u"]++);
  await env.DB.batch(COMPONENTS.map(({ id }, i) => env.DB.prepare(
    "INSERT INTO daily (day, comp, ok, degraded, down, unknown) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (day, comp) DO UPDATE SET " +
    "ok = excluded.ok, degraded = excluded.degraded, down = excluded.down, unknown = excluded.unknown",
  ).bind(key, id, counts[i].o, counts[i].d, counts[i].x, counts[i].u)));
}

export async function rebuildHistory(env, now) {
  const DB = env.DB;
  const days = [];
  for (let i = 89; i >= 0; i--) days.push(dayKey(now - i * DAY));
  const rows = (await DB.prepare("SELECT day, comp, ok, degraded, down, unknown FROM daily WHERE day >= ?").bind(days[0]).all()).results;
  const incidents = (await DB.prepare("SELECT id, title, impact, status, comps, started, updated, resolved FROM incidents WHERE started >= ? ORDER BY started DESC LIMIT 30")
    .bind(now - 90 * DAY).all()).results;
  const updates = incidents.length
    ? (await DB.prepare(`SELECT incident, t, status, body FROM incident_updates WHERE incident IN (${incidents.map(() => "?").join(",")}) ORDER BY t`)
      .bind(...incidents.map((i) => i.id)).all()).results
    : [];
  const by = {};
  for (const r of rows) by[`${r.comp}|${r.day}`] = [r.ok, r.degraded, r.down, r.unknown];
  const h = {
    built: now,
    days,
    comps: Object.fromEntries(COMPONENTS.map(({ id }) => [id, days.map((d) => by[`${id}|${d}`] || null)])),
    incidents: incidents.map((i) => ({
      id: i.id, title: i.title, impact: i.impact, status: i.status, comps: Object.keys(JSON.parse(i.comps)),
      started: i.started, updated: i.updated, resolved: i.resolved,
      updates: updates.filter((u) => u.incident === i.id).map((u) => ({ t: u.t, status: u.status, body: u.body })),
    })),
  };
  await DB.prepare("INSERT INTO cache (k, v, updated) VALUES ('history', ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, updated = excluded.updated")
    .bind(JSON.stringify(h), now).run();
}

async function prune(env, tick, now) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM samples WHERE tick < ?").bind(tick - 3 * 1440),
    env.DB.prepare("DELETE FROM daily WHERE day < ?").bind(dayKey(now - 120 * DAY)),
    env.DB.prepare("DELETE FROM incident_updates WHERE incident IN (SELECT id FROM incidents WHERE status = 'resolved' AND started < ?)").bind(now - 120 * DAY),
    env.DB.prepare("DELETE FROM incidents WHERE status = 'resolved' AND started < ?").bind(now - 120 * DAY),
    env.DB.prepare("DELETE FROM notifications WHERE created < ? AND state != 'pending'").bind(now - 30 * DAY),
  ]);
}

// ---------- outbox: up to 5 attempts (backoff 1, 2, 4, 8 min), 60 sent per local day ----------
// Past the cap, rows are marked capped and merged into one summary an hour (W1.1). Urgent rows (chat or gateway down)
// and the summaries themselves are never capped.
async function summarizeCapped(env, now) {
  const DB = env.DB;
  const c = await DB.prepare("SELECT COUNT(*) AS n, MIN(created) AS first, MAX(id) AS last FROM notifications WHERE state = 'capped'").first();
  if (!c || !c.n) return;
  const prevSum = await DB.prepare("SELECT MAX(created) AS t FROM notifications WHERE dedupe LIKE 'capsum:%'").first();
  if (prevSum && prevSum.t && now - prevSum.t < HOUR) return;
  const latest = await DB.prepare("SELECT title, body FROM notifications WHERE id = ?").bind(c.last).first();
  const body = `${c.n === 1 ? "1 alerta retido" : `${c.n} alertas retidos`} pelo limite de ${DAY_CAP} por dia, desde ${fmt(c.first)}. ` +
    `O mais recente:\n${latest.title}\n${latest.body}\n\nO estado atual está na página de status.`;
  await DB.batch([
    DB.prepare("INSERT INTO notifications (dedupe, title, body, priority, tags, created, next_at) VALUES (?, 'tetatet: resumo de alertas', ?, 3, 'inbox_tray', ?, ?) ON CONFLICT (dedupe) DO NOTHING")
      .bind(`capsum:${Math.floor(now / HOUR)}`, body, now, now),
    DB.prepare("UPDATE notifications SET state = 'summarized' WHERE state = 'capped' AND id <= ?").bind(c.last),
  ]);
}

export async function drainOutbox(env, now) {
  if (!env.NTFY_TOPIC) return;
  const DB = env.DB;
  await summarizeCapped(env, now);
  const due = (await DB.prepare("SELECT id, dedupe, title, body, priority, tags, attempts FROM notifications WHERE state = 'pending' AND next_at <= ? ORDER BY id LIMIT 5").bind(now).all()).results;
  if (!due.length) return;
  let sent = (await DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE state = 'sent' AND sent_at >= ?").bind(dayStart(dayKey(now))).first()).n;
  for (const n of due) {
    const exempt = n.priority >= URGENT || n.dedupe.startsWith("capsum:");
    if (sent >= DAY_CAP && !exempt) {
      await DB.prepare("UPDATE notifications SET state = 'capped' WHERE id = ?").bind(n.id).run();
      continue;
    }
    const message = sent === DAY_CAP - 1 && !exempt
      ? `${n.body}\n\nLimite de ${DAY_CAP} alertas por dia atingido. Até a meia-noite, os próximos chegam num resumo por hora. Chat ou mensagens ao vivo fora do ar chegam na hora.`
      : n.body;
    try {
      const r = await fetch(env.NTFY_URL || NTFY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: env.NTFY_TOPIC, title: n.title, message, priority: n.priority, tags: n.tags ? n.tags.split(",") : [], click: SELF }),
        signal: AbortSignal.timeout(5000),
      });
      await r.body?.cancel();
      if (!r.ok) throw new Error(`ntfy HTTP ${r.status}`);
      await DB.prepare("UPDATE notifications SET state = 'sent', sent_at = ?, attempts = attempts + 1, error = NULL WHERE id = ?").bind(Date.now(), n.id).run();
      sent++;
    } catch (e) {
      const attempts = n.attempts + 1;
      const err = String((e && e.message) || e).slice(0, 120);
      if (attempts >= 5) await DB.prepare("UPDATE notifications SET state = 'failed', attempts = ?, error = ? WHERE id = ?").bind(attempts, err, n.id).run();
      else await DB.prepare("UPDATE notifications SET attempts = ?, next_at = ?, error = ? WHERE id = ?").bind(attempts, now + 2 ** (attempts - 1) * MIN, err, n.id).run();
    }
  }
}

// ---------- public rendering ----------
const SEC = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
  "Cross-Origin-Resource-Policy": "cross-origin",
};
const CORS = { "Access-Control-Allow-Origin": CHAT, "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS", "Access-Control-Max-Age": "86400", Vary: "Origin" };

async function load(env) {
  const [cur, hist] = await env.DB.batch([
    env.DB.prepare("SELECT updated, summary FROM current WHERE id = 1"),
    env.DB.prepare("SELECT v FROM cache WHERE k = 'history'"),
  ]);
  const c = cur.results[0];
  const h = hist.results[0];
  return { summary: c ? JSON.parse(c.summary) : null, history: h ? JSON.parse(h.v) : null };
}
// A component whose data is older than STALE_MS shows as unknown, even if the cron has stopped.
function view(summary, now) {
  const stale = !summary || now - summary.updated > STALE_MS;
  const comps = COMPONENTS.map((c) => {
    const s = summary && summary.comps.find((x) => x.id === c.id);
    return { ...c, status: stale || !s ? "unknown" : s.status, since: s ? s.since : null };
  });
  return { stale, comps, incidents: summary ? summary.incidents : [], updated: summary ? summary.updated : null };
}
// Incidents about the server alone with only degraded impact (a late backup, a failed health.sh check) stay on the page
// but are left out of summary.json, so they don't put a banner in everyone's chat.
const userFacing = (i) => i.impact !== "DEGRADEDPERFORMANCE" || i.comps.some((c) => c !== "server");
const iso = (ms) => new Date(ms).toISOString();

export function instatusSummary(summary, now) {
  const v = view(summary, now);
  const active = v.incidents.filter(userFacing);
  const issues = active.length || v.comps.some((c) => c.status === "down" || c.status === "degraded");
  return {
    page: { name: "tetatet", url: SELF, status: issues ? "HASISSUES" : "UP" },
    activeIncidents: active.map((i) => ({
      id: String(i.id), name: i.title, started: iso(i.started), status: i.status.toUpperCase(), impact: i.impact,
      url: `${SELF}/#incidente-${i.id}`, updatedAt: iso(i.updated),
    })),
    activeMaintenances: [],
  };
}
export function instatusComponents(summary, now) {
  return { components: view(summary, now).comps.map((c) => ({ id: c.id, name: c.name, status: INSTATUS_COMP[c.status], activeMaintenances: [] })) };
}

function bar(day, counts) {
  if (!counts || counts[0] + counts[1] + counts[2] === 0) return `<span class="bar k-none" title="${fmtDay(day)}: sem dados"></span>`;
  const [ok, deg, down] = counts;
  const k = down >= 60 ? "k-down" : down > 0 ? "k-part" : deg > 0 ? "k-deg" : "k-ok";
  const parts = [];
  if (down) parts.push(`${dur(down)} fora do ar`);
  if (deg) parts.push(`${dur(deg)} instável`);
  const pct = ((ok + deg) / (ok + deg + down)) * 100;
  return `<span class="bar ${k}" title="${fmtDay(day)}: ${parts.length ? parts.join(", ") : "sem falhas"} (${pctText(pct)})"></span>`;
}
const pctText = (p) => `${p >= 99.995 ? "100" : p.toFixed(2).replace(".", ",")}% no ar`;

function uptime(list) {
  let up = 0, all = 0;
  for (const c of list || []) if (c) { up += c[0] + c[1]; all += c[0] + c[1] + c[2]; }
  return all ? (up / all) * 100 : null;
}

function incidentHtml(i, now) {
  const end = i.resolved || now;
  const ups = (i.updates || []).slice().reverse().map((u) => `<li><span class="when">${fmt(u.t)}</span> <strong>${esc(INCIDENT_STATUS[u.status] || u.status)}</strong>: ${esc(u.body)}</li>`).join("");
  return `<article class="incident ${i.status === "resolved" ? "resolved" : "open"}" id="incidente-${esc(i.id)}">
<h3>${esc(i.title)}</h3>
<p class="meta">${esc(INCIDENT_STATUS[i.status] || i.status)} · começou ${fmt(i.started)}${i.resolved ? ` · resolvido ${fmt(i.resolved)}` : ""} · ${dur((end - i.started) / MIN)}${i.comps.length ? ` · ${esc(names(i.comps))}` : ""}</p>
${ups ? `<ul class="updates">${ups}</ul>` : ""}
</article>`;
}

export function renderPage(summary, history, now, path = "/") {
  const v = view(summary, now);
  const down = v.comps.filter((c) => c.status === "down");
  const deg = v.comps.filter((c) => c.status === "degraded");
  let banner;
  if (v.stale) banner = ["b-unk", "Monitoramento atrasado", v.updated ? `A última verificação foi ${fmt(v.updated)}. O estado abaixo pode estar desatualizado.` : "Ainda não há verificações."];
  else if (down.length) banner = ["b-down", down.some((c) => c.id === "chat") && down.some((c) => c.id === "gateway") ? "Servidor inacessível" : `Fora do ar: ${down.map((c) => c.name).join(", ")}`, `Última verificação: ${fmt(v.updated)}.`];
  else if (deg.length) banner = ["b-deg", `Instabilidade: ${deg.map((c) => c.name).join(", ")}`, `Última verificação: ${fmt(v.updated)}.`];
  else banner = ["b-ok", "Tudo funcionando", `Última verificação: ${fmt(v.updated)}.`];
  const days = history ? history.days : [];
  const comps = v.comps.map((c) => {
    const list = history ? history.comps[c.id] : [];
    const up = uptime(list);
    return `<li class="comp">
<div class="row"><span class="name">${esc(c.name)}</span><span class="chip c-${c.status}">${LABEL[c.status]}</span></div>
<p class="desc">${esc(c.desc)}</p>
<div class="bars" role="img" aria-label="${esc(c.name)}, últimos 90 dias: ${up == null ? "sem dados" : pctText(up)}">${days.map((d, i) => bar(d, list[i])).join("")}</div>
<div class="legend"><span>90 dias atrás</span><span>${up == null ? "sem dados" : pctText(up)}</span><span>hoje</span></div>
</li>`;
  }).join("\n");
  const open = v.incidents;
  const past = (history ? history.incidents : []).filter((i) => i.status === "resolved");
  const openFull = open.map((i) => (history && history.incidents.find((h) => h.id === i.id)) || i);
  const incidents = openFull.length || past.length
    ? openFull.map((i) => incidentHtml(i, now)).join("\n") + past.map((i) => incidentHtml(i, now)).join("\n")
    : `<p class="none">Nenhum incidente nos últimos 90 dias.</p>`;
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta http-equiv="refresh" content="60">
<title>Status · tetatet</title>
<link rel="stylesheet" href="/style.css">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
</head>
<body>
<main>
<header><a class="brand" href="${SITE}">tetatet</a><span class="sub">status</span></header>
<section class="banner ${banner[0]}" aria-live="polite"><h1>${esc(banner[1])}</h1><p>${esc(banner[2])}</p></section>
${path === "/history" ? "" : `<section aria-labelledby="h-servicos"><h2 id="h-servicos">Serviços</h2>
<ul class="comps">
${comps}
</ul></section>`}
<section id="incidentes" aria-labelledby="h-incidentes"><h2 id="h-incidentes">Incidentes</h2>
${incidents}
</section>
<footer>
<p>Esta página testa o chat a cada minuto, de fora do servidor, e se atualiza sozinha. Horários de Brasília.</p>
<p><a href="${SITE}/changelog">Novidades</a> · <a href="${CHAT}">Abrir o chat</a>${path === "/history" ? ` · <a href="/">Status atual</a>` : ""}</p>
</footer>
</main>
</body>
</html>
`;
}

export const CSS = `:root{--page:#fafbfd;--ink:#111932;--muted:#475166;--tile:#fff;--rule:#c9d2e0;--link:#25459d;--ok:#1f7a4d;--deg:#a8740f;--part:#c25a14;--down:#b3261e;--none:#dfe5ee;--ok-bg:#e6f4ec;--deg-bg:#fbf1dc;--down-bg:#fbe7e5;--unk-bg:#eceff4;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--page:#1d1816;--ink:#f1f4f9;--muted:#c3c8d0;--tile:#26201d;--rule:#3a332e;--link:#a1bbf7;--ok:#4cc38a;--deg:#e3ab3b;--part:#f08a4b;--down:#f2766b;--none:#3a332e;--ok-bg:#16302a;--deg-bg:#3a2e14;--down-bg:#3d1d1a;--unk-bg:#2b2724}}
*{box-sizing:border-box}html{background:var(--page)}body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:46rem;margin:0 auto;padding:1.5rem 1rem 3rem}a{color:var(--link)}
header{display:flex;align-items:baseline;gap:.5rem;margin-bottom:1.25rem}.brand{font-weight:700;font-size:1.35rem;text-decoration:none;color:var(--ink)}.sub{color:var(--muted)}
.banner{border-radius:.75rem;padding:1rem 1.25rem;margin-bottom:2rem;border:1px solid var(--rule)}.banner h1{margin:0;font-size:1.3rem}.banner p{margin:.25rem 0 0;color:var(--muted)}
.b-ok{background:var(--ok-bg)}.b-deg{background:var(--deg-bg)}.b-down{background:var(--down-bg)}.b-unk{background:var(--unk-bg)}
h2{font-size:1.05rem;margin:2rem 0 .75rem}.comps{list-style:none;margin:0;padding:0;border:1px solid var(--rule);border-radius:.75rem;background:var(--tile)}
.comp{padding:1rem 1.25rem;border-top:1px solid var(--rule)}.comp:first-child{border-top:0}.row{display:flex;justify-content:space-between;gap:1rem;align-items:center}
.name{font-weight:600}.desc{margin:.15rem 0 .6rem;color:var(--muted);font-size:.9rem}
.chip{font-size:.85rem;font-weight:600;white-space:nowrap}.c-ok{color:var(--ok)}.c-degraded{color:var(--deg)}.c-down{color:var(--down)}.c-unknown{color:var(--muted)}
.bars{display:flex;gap:1px;height:2rem}.bar{flex:1;border-radius:2px;background:var(--none)}.k-ok{background:var(--ok)}.k-deg{background:var(--deg)}.k-part{background:var(--part)}.k-down{background:var(--down)}
.legend{display:flex;justify-content:space-between;color:var(--muted);font-size:.8rem;margin-top:.3rem}
.incident{border:1px solid var(--rule);border-radius:.75rem;background:var(--tile);padding:1rem 1.25rem;margin-bottom:.75rem}.incident.open{border-color:var(--down)}
.incident h3{margin:0;font-size:1rem}.meta{margin:.2rem 0 .5rem;color:var(--muted);font-size:.85rem}.updates{margin:0;padding-left:1.1rem;font-size:.9rem}.when{color:var(--muted)}
.none{color:var(--muted)}footer{margin-top:2.5rem;color:var(--muted);font-size:.85rem}footer p{margin:.3rem 0}
@media (max-width:30rem){.bars{height:1.6rem}.comp,.incident,.banner{padding:.85rem 1rem}}
`;
const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#25459d"/><path d="M18 20h28v7H35.5v19h-7V27H18z" fill="#fafbfd"/></svg>`;

function respond(body, status, type, extra = {}) {
  return new Response(body, { status, headers: { "Content-Type": type, ...SEC, ...extra } });
}
const json = (obj, status = 200, extra = {}) => respond(JSON.stringify(obj), status, "application/json; charset=utf-8", { "Cache-Control": "no-store", ...extra });

// ---------- authenticated API ----------
async function heartbeat(req, env) {
  if (!(await authed(req, env.HEARTBEAT_TOKEN_HASH))) return json({ error: "unauthorized" }, 401);
  const text = await req.text();
  if (text.length > 4096) return json({ error: "too large" }, 413);
  let b;
  try {
    b = JSON.parse(text);
  } catch {
    return json({ error: "bad json" }, 400);
  }
  const nowS = Math.floor(Date.now() / 1000);
  if (!b || !Number.isInteger(b.t) || Math.abs(nowS - b.t) > 120) return json({ error: "t must be within 120 s of now" }, 400);
  if (typeof b.ok !== "boolean") return json({ error: "ok must be a boolean" }, 400);
  const comps = {};
  for (const k of HB_KEYS) if (b.components && (b.components[k] === "ok" || b.components[k] === "fail")) comps[k] = b.components[k];
  const rel = typeof b.release === "string" && /^[\w.-]{1,64}$/.test(b.release) ? b.release : null;
  const r = await env.DB.prepare(
    "INSERT INTO heartbeat (id, t, received, ok, components, release) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET " +
    "t = excluded.t, received = excluded.received, ok = excluded.ok, components = excluded.components, release = excluded.release WHERE excluded.t > heartbeat.t",
  ).bind(b.t, Date.now(), b.ok ? 1 : 0, JSON.stringify(comps), rel).run();
  if (!r.meta.changes) return json({ error: "replayed or older t" }, 409);
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

async function statusJson(env) {
  const DB = env.DB;
  const now = Date.now();
  const cur = await DB.prepare("SELECT last_tick, updated, state FROM current WHERE id = 1").first();
  const hb = await DB.prepare("SELECT t, received, ok, components, release FROM heartbeat WHERE id = 1").first();
  const out = (await DB.prepare("SELECT id, dedupe, title, state, attempts, created, sent_at, error FROM notifications ORDER BY id DESC LIMIT 20").all()).results;
  const sent = (await DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE state = 'sent' AND sent_at >= ?").bind(dayStart(dayKey(now))).first()).n;
  return json({
    now, last_tick: cur ? cur.last_tick : null, age_s: cur ? Math.round((now - cur.updated) / 1000) : null,
    state: cur ? JSON.parse(cur.state) : null,
    heartbeat: hb ? { t: hb.t, age_s: Math.round((now - hb.received) / 1000), ok: !!hb.ok, components: JSON.parse(hb.components), release: hb.release } : null,
    outbox: { sent_today: sent, cap: DAY_CAP, recent: out },
  });
}

async function adminIncident(req, env) {
  let b;
  try {
    b = await req.json();
  } catch {
    return json({ error: "bad json" }, 400);
  }
  const now = Date.now();
  const body = typeof b.body === "string" ? b.body.trim().slice(0, 1000) : "";
  const status = b.status || "investigating";
  if (!INCIDENT_STATUS[status]) return json({ error: "status must be investigating, identified, monitoring or resolved" }, 400);
  if (b.id == null) {
    const title = typeof b.title === "string" ? b.title.trim().slice(0, 120) : "";
    if (!title || !body) return json({ error: "title and body are required" }, 400);
    const impact = IMPACTS.includes(b.impact) ? b.impact : "PARTIALOUTAGE";
    const comps = Object.fromEntries((Array.isArray(b.comps) ? b.comps : []).filter((c) => NAME[c]).map((c) => [c, "manual"]));
    const id = Math.floor(now / 1000);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO incidents (id, title, impact, status, comps, auto, started, updated, resolved) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)")
        .bind(id, title, impact, status, JSON.stringify(comps), now, now, status === "resolved" ? now : null),
      env.DB.prepare("INSERT INTO incident_updates (incident, t, status, body) VALUES (?, ?, ?, ?)").bind(id, now, status, body),
    ]);
    await rebuildHistory(env, now);
    return json({ id, status }, 201);
  }
  const inc = await env.DB.prepare("SELECT id FROM incidents WHERE id = ?").bind(b.id).first();
  if (!inc || !body) return json({ error: inc ? "body is required" : "no such incident" }, inc ? 400 : 404);
  await env.DB.batch([
    env.DB.prepare("UPDATE incidents SET status = ?, updated = ?, resolved = ? WHERE id = ?").bind(status, now, status === "resolved" ? now : null, inc.id),
    env.DB.prepare("INSERT INTO incident_updates (incident, t, status, body) VALUES (?, ?, ?, ?)").bind(inc.id, now, status, body),
  ]);
  await rebuildHistory(env, now);
  return json({ id: inc.id, status });
}

async function api(req, env, path) {
  if (path === "/api/heartbeat" && req.method === "POST") return heartbeat(req, env);
  const admin = { "GET /api/status.json": 1, "POST /api/admin/test-alert": 1, "POST /api/admin/incident": 1 };
  if (!admin[`${req.method} ${path}`]) return json({ error: "not found" }, 404);
  if (!(await authed(req, env.ADMIN_TOKEN_HASH))) return json({ error: "unauthorized" }, 401);
  if (path === "/api/status.json") return statusJson(env);
  if (path === "/api/admin/incident") return adminIncident(req, env);
  const now = Date.now();
  await env.DB.prepare("INSERT INTO notifications (dedupe, title, body, priority, tags, created, next_at) VALUES (?, ?, ?, 3, 'test_tube', ?, ?)")
    .bind(`test:${now}`, "tetatet: alerta de teste", `Teste enviado pela página de status em ${fmt(now)}. Se chegou, os alertas funcionam.`, now, now).run();
  await drainOutbox(env, now);
  const row = await env.DB.prepare("SELECT state, attempts, error FROM notifications WHERE dedupe = ?").bind(`test:${now}`).first();
  return json(row);
}

async function publicRoute(req, env, path) {
  const now = Date.now();
  if (path === "/style.css") return respond(CSS, 200, "text/css; charset=utf-8", { "Cache-Control": "public, max-age=3600" });
  if (path === "/favicon.svg") return respond(FAVICON, 200, "image/svg+xml", { "Cache-Control": "public, max-age=86400" });
  if (path === "/robots.txt") return respond("User-agent: *\nDisallow: /\n", 200, "text/plain; charset=utf-8", { "Cache-Control": "public, max-age=86400" });
  if (path === "/summary.json" || path === "/components.json") {
    const { summary } = await load(env);
    const body = path === "/summary.json" ? instatusSummary(summary, now) : instatusComponents(summary, now);
    return respond(JSON.stringify(body), 200, "application/json; charset=utf-8", { "Cache-Control": "public, max-age=30", ...CORS });
  }
  if (path === "/" || path === "/history") {
    const { summary, history } = await load(env);
    return respond(renderPage(summary, history, now, path), 200, "text/html; charset=utf-8", { "Cache-Control": "public, max-age=30" });
  }
  return respond("Página não encontrada.\n", 404, "text/plain; charset=utf-8", { "Cache-Control": "public, max-age=300" });
}

export default {
  async scheduled(event, env) {
    await runTick(env, event.scheduledTime);
  },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path.startsWith("/api/")) return api(req, env, path);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, ...SEC } });
    if (req.method !== "GET" && req.method !== "HEAD") return respond("Método não permitido.\n", 405, "text/plain; charset=utf-8", { Allow: "GET, HEAD, OPTIONS" });
    // Public pages are cached for 30 s at the edge (custom domain only), so a burst of visitors costs one D1 read.
    const cache = typeof caches !== "undefined" ? caches.default : null;
    const key = new Request(url.origin + path);
    let res = cache ? await cache.match(key) : null;
    if (!res) {
      res = await publicRoute(req, env, path);
      if (cache && res.status === 200) ctx.waitUntil(cache.put(key, res.clone()));
    }
    return req.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
  },
};
