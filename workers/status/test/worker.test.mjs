// node --import ./test/register.mjs --test test/  (from workers/status). No network: fetch and connect are stubbed.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { d1 } from "./d1.mjs";
import worker, { CHAT, step, runTick, drainOutbox, renderPage, instatusSummary, rebuildHistory } from "../worker.mjs";

const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const MIN = 60e3;
let env, net, ntfySent;

function fakeWs() {
  const ls = {};
  return {
    accept() { setTimeout(() => (ls.message || []).forEach((f) => f({ data: JSON.stringify({ op: 10, d: { heartbeat_interval: 41250 } }) })), 1); },
    addEventListener(t, f) { (ls[t] ||= []).push(f); },
    close() {},
  };
}
function fakeSocket(ok) {
  let req, sent = false;
  return {
    opened: ok ? Promise.resolve() : Promise.reject(new Error("refused")),
    writable: { getWriter: () => ({ write: async (b) => { req = b; }, releaseLock() {} }) },
    readable: { getReader: () => ({
      read: async () => {
        if (sent) return { done: true };
        sent = true;
        const r = new Uint8Array(20); r[0] = 1; r[1] = 1; r.set(req.slice(4, 20), 4);
        return { value: r, done: false };
      },
      releaseLock() {},
    }) },
    close: async () => {},
  };
}
function stubNet() {
  const cfg = { web: 200, api: 200, media: 200, gateway: true, turn: true, ntfy: 200, hc: [{ slug: "tetatet-vps-health", status: "up" }, { slug: "tetatet-backup", status: "up" }] };
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    if (url === CHAT + "/_health") return new Response("OK", { status: cfg.web });
    if (url === CHAT + "/api/_health") return new Response("OK", { status: cfg.api });
    if (url === CHAT + "/media/_health") return new Response("OK", { status: cfg.media });
    if (url.startsWith(CHAT + "/gateway")) return cfg.gateway ? { status: 101, webSocket: fakeWs(), body: null } : new Response("bad gateway", { status: 502 });
    if (url === "https://ntfy.sh/") { ntfySent.push(JSON.parse(init.body)); return new Response("{}", { status: cfg.ntfy }); }
    if (url === "https://healthchecks.io/api/v3/checks/") return Response.json({ checks: cfg.hc });
    if (url.startsWith("https://hc-ping.com/")) return new Response("OK");
    throw new Error("unexpected fetch " + url);
  };
  globalThis.__connect = () => fakeSocket(cfg.turn);
  return cfg;
}
const req = (path, init = {}) => worker.fetch(new Request("https://status.tetatet.example" + path, init), env, { waitUntil() {} });
const hbBody = (t, extra = {}) => JSON.stringify({ t, ok: true, release: "2026.1027.212650", components: { edge: "ok", containers: "ok", disk: "ok" }, ...extra });
const postHb = (body, token = "hb-token") => req("/api/heartbeat", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body });
const rows = (sql, ...a) => env.DB.db.prepare(sql).all(...a);

beforeEach(() => {
  env = { DB: d1(SCHEMA), HEARTBEAT_TOKEN_HASH: sha("hb-token"), ADMIN_TOKEN_HASH: sha("admin-token"), NTFY_TOPIC: "topic", HC_PING_URL: "https://hc-ping.com/x", HC_API_KEY_READONLY: "ro" };
  net = stubNet();
  ntfySent = [];
});

test("state machine: down after 3 fails, up after 2 passes, degraded after 3 slow", () => {
  let s = step(undefined, "ok", 1);
  assert.equal(s.status, "ok");
  s = step(s, "fail", 2); s = step(s, "fail", 3);
  assert.equal(s.status, "ok");
  s = step(s, "fail", 4);
  assert.equal(s.status, "down");
  assert.equal(s.since, 4);
  s = step(s, "ok", 5);
  assert.equal(s.status, "down");
  s = step(s, "ok", 6);
  assert.equal(s.status, "ok");
  s = step(s, "slow", 7); s = step(s, "slow", 8);
  assert.equal(s.status, "ok");
  s = step(s, "slow", 9);
  assert.equal(s.status, "degraded");
  s = step(s, "ok", 10); s = step(s, "ok", 11);
  assert.equal(s.status, "ok");
  assert.equal(step(undefined, "fail", 1).status, "unknown");
});

test("a duplicate or out-of-order tick changes nothing", async () => {
  const t = Date.now();
  await postHb(hbBody(Math.floor(t / 1000)));
  const a = await runTick(env, t + MIN);
  assert.ok(!a.skipped);
  const before = JSON.stringify(rows("SELECT * FROM current"));
  assert.equal((await runTick(env, t + MIN)).skipped, "duplicate");
  await runTick(env, t + 3 * MIN);
  const after3 = JSON.stringify(rows("SELECT * FROM current"));
  assert.notEqual(after3, before);
  assert.equal((await runTick(env, t + 2 * MIN)).skipped, "out of order");
  assert.equal(JSON.stringify(rows("SELECT * FROM current")), after3);
});

test("an outage of chat, gateway and media is one incident and one alert; recovery resolves it", async () => {
  const t = Math.floor(Date.now() / MIN) * MIN;
  await postHb(hbBody(Math.floor(Date.now() / 1000)));
  await runTick(env, t);
  await runTick(env, t + MIN);
  Object.assign(net, { web: 502, api: 502, media: 502, gateway: false });
  for (let i = 2; i <= 4; i++) await runTick(env, t + i * MIN);
  const inc = rows("SELECT * FROM incidents");
  assert.equal(inc.length, 1);
  assert.equal(inc[0].title, "Servidor inacessível");
  assert.equal(inc[0].impact, "MAJOROUTAGE");
  assert.equal(ntfySent.length, 1);
  assert.equal(ntfySent[0].title, "tetatet: servidor inacessível");
  assert.match(ntfySent[0].message, /Chat \(web e API\): fora do ar/);
  const s = JSON.parse(rows("SELECT summary FROM current")[0].summary);
  const pub = instatusSummary(s, Date.now());
  assert.equal(pub.page.status, "HASISSUES");
  assert.equal(pub.activeIncidents.length, 1);
  assert.equal(pub.activeIncidents[0].status, "INVESTIGATING");
  assert.equal(pub.activeIncidents[0].impact, "MAJOROUTAGE");
  assert.ok(pub.activeIncidents[0].url.startsWith("https://status.tetatet.example/#incidente-"));
  Object.assign(net, { web: 200, api: 200, media: 200, gateway: true });
  await runTick(env, t + 5 * MIN);
  await runTick(env, t + 6 * MIN);
  const done = rows("SELECT status, resolved FROM incidents");
  assert.equal(done[0].status, "resolved");
  assert.ok(done[0].resolved);
  assert.equal(ntfySent.length, 2);
  assert.equal(ntfySent[1].title, "tetatet: normalizado");
  assert.equal(rows("SELECT COUNT(*) AS n FROM incidents")[0].n, 1);
  const page = await (await req("/")).text();
  assert.match(page, /Tudo funcionando/);
  assert.match(page, /Servidor inacessível/);
  assert.match(page, /Resolvido/);
});

test("outbox retries with backoff, gives up after 5 attempts, and the status API shows the failure", async () => {
  net.ntfy = 500;
  const t0 = Date.now();
  env.DB.db.prepare("INSERT INTO notifications (dedupe, title, body, priority, tags, created, next_at) VALUES ('x', 't', 'b', 3, '', ?, ?)").run(t0, t0);
  const next = [];
  let now = t0;
  for (let i = 0; i < 5; i++) {
    await drainOutbox(env, now);
    const r = rows("SELECT attempts, next_at, state FROM notifications")[0];
    next.push(r.state === "pending" ? (r.next_at - now) / MIN : r.state);
    now = r.next_at;
  }
  assert.deepEqual(next, [1, 2, 4, 8, "failed"]);
  assert.equal(ntfySent.length, 5);
  const st = await (await req("/api/status.json", { headers: { Authorization: "Bearer admin-token" } })).json();
  assert.equal(st.outbox.recent[0].state, "failed");
  assert.match(st.outbox.recent[0].error, /ntfy HTTP 500/);
});

test("60 alerts a day: the 60th says so, the rest are capped", async () => {
  const now = Date.now();
  const ins = env.DB.db.prepare("INSERT INTO notifications (dedupe, title, body, priority, tags, created, next_at, state, sent_at) VALUES (?, 't', 'b', 3, '', ?, ?, ?, ?)");
  for (let i = 0; i < 59; i++) ins.run(`s${i}`, now, now, "sent", now);
  ins.run("p1", now, now, "pending", null);
  ins.run("p2", now, now, "pending", null);
  await drainOutbox(env, now);
  assert.equal(ntfySent.length, 1);
  assert.match(ntfySent[0].message, /Limite de 60 alertas por dia/);
  assert.equal(rows("SELECT state FROM notifications WHERE dedupe = 'p2'")[0].state, "capped");
});

test("stale data renders as unknown with 'monitoring delayed', even with the cron stopped", async () => {
  const t = Date.now();
  await postHb(hbBody(Math.floor(t / 1000)));
  await runTick(env, t);
  const s = JSON.parse(rows("SELECT summary FROM current")[0].summary);
  const page = renderPage(s, null, Date.now() + 10 * MIN);
  assert.match(page, /Monitoramento atrasado/);
  assert.equal((page.match(/c-unknown/g) || []).length, 5);
  assert.ok(!/c-ok/.test(page));
  assert.match(renderPage(s, null, Date.now()), /Tudo funcionando/);
});

test("heartbeat auth, replay and clock checks", async () => {
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await req("/api/heartbeat", { method: "POST", body: hbBody(now) })).status, 401);
  assert.equal((await postHb(hbBody(now), "wrong")).status, 401);
  assert.equal((await postHb(hbBody(now))).status, 204);
  assert.equal((await postHb(hbBody(now))).status, 409);
  assert.equal((await postHb(hbBody(now - 5))).status, 409);
  assert.equal((await postHb(hbBody(now - 300))).status, 400);
  assert.equal((await postHb("{not json")).status, 400);
  assert.equal((await postHb(hbBody(now + 1))).status, 204);
});

test("host detail in a heartbeat never reaches a public route; failed components show only to the admin", async () => {
  const now = Math.floor(Date.now() / 1000);
  const secretish = "disk free 3G on /dev/sda1 tetatet-host 192.0.2.10";
  await postHb(hbBody(now, { ok: false, fail: [secretish], host: secretish, components: { containers: "fail", disk: secretish } }));
  await runTick(env, Date.now());
  for (const p of ["/", "/history", "/summary.json", "/components.json"]) {
    const body = await (await req(p)).text();
    assert.ok(!body.includes("sda1") && !body.includes("192.0.2.") && !body.includes("tetatet-host"), p);
  }
  const st = await (await req("/api/status.json", { headers: { Authorization: "Bearer admin-token" } })).json();
  assert.deepEqual(st.heartbeat.components, { containers: "fail" });
  assert.match(st.state.why.join(" "), /containers/);
  assert.equal((await req("/api/status.json")).status, 401);
  assert.equal((await req("/api/status.json", { headers: { Authorization: "Bearer hb-token" } })).status, 401);
});

test("incident text is escaped, the page has no script, and headers are strict", async () => {
  const r = await req("/api/admin/incident", {
    method: "POST", headers: { Authorization: "Bearer admin-token" },
    body: JSON.stringify({ title: "<script>alert(1)</script> & ]]>", body: "Teste <b>negrito</b> & aspas \"", impact: "PARTIALOUTAGE", comps: ["chat"] }),
  });
  assert.equal(r.status, 201);
  await runTick(env, Date.now());
  const res = await req("/");
  const page = await res.text();
  assert.ok(!/<script/i.test(page));
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; \]\]&gt;/);
  assert.match(page, /&lt;b&gt;negrito&lt;\/b&gt;/);
  assert.match(res.headers.get("Content-Security-Policy"), /default-src 'none'; style-src 'self'/);
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(page, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(page, /https:\/\/tetatet\.app\.br\/changelog/);
  const sj = await req("/summary.json");
  assert.equal(sj.headers.get("Access-Control-Allow-Origin"), "https://chat.tetatet.example");
  const body = await sj.json();
  assert.equal(body.activeIncidents.length, 1);
  assert.equal(body.activeIncidents[0].name, "<script>alert(1)</script> & ]]>");
  const id = body.activeIncidents[0].id;
  const r2 = await req("/api/admin/incident", { method: "POST", headers: { Authorization: "Bearer admin-token" }, body: JSON.stringify({ id: Number(id), status: "resolved", body: "Feito." }) });
  assert.equal(r2.status, 200);
  await runTick(env, Date.now() + MIN);
  assert.equal((await (await req("/summary.json")).json()).activeIncidents.length, 0);
});

test("a server-only degraded incident stays on the page but out of summary.json", async () => {
  const t = Math.floor(Date.now() / (5 * MIN)) * 5 * MIN;
  await postHb(hbBody(Math.floor(Date.now() / 1000)));
  await runTick(env, t);
  net.hc = [{ slug: "tetatet-vps-health", status: "up" }, { slug: "tetatet-backup", status: "down" }];
  for (let i = 1; i <= 5; i++) await runTick(env, t + i * 5 * MIN); // ticks on multiples of 5 re-read Healthchecks.io
  const inc = rows("SELECT title, impact FROM incidents");
  assert.equal(inc.length, 1);
  assert.equal(inc[0].impact, "DEGRADEDPERFORMANCE");
  assert.match(ntfySent.at(-1).message, /backup atrasado/);
  const s = JSON.parse(rows("SELECT summary FROM current")[0].summary);
  assert.equal(instatusSummary(s, Date.now()).activeIncidents.length, 0);
  await rebuildHistory(env, Date.now());
  assert.match(await (await req("/")).text(), /Servidor: instabilidade/);
});

test("voice is degraded when one TURN port fails and down when both do", async () => {
  const t = Math.floor(Date.now() / MIN) * MIN;
  await postHb(hbBody(Math.floor(Date.now() / 1000)));
  await runTick(env, t);
  let n = 0;
  globalThis.__connect = (addr) => fakeSocket(addr.port !== 443 || ++n < 0);
  for (let i = 1; i <= 3; i++) await runTick(env, t + i * MIN);
  assert.equal(JSON.parse(rows("SELECT state FROM current")[0].state).comps.voice.status, "degraded");
  globalThis.__connect = () => fakeSocket(false);
  for (let i = 4; i <= 6; i++) await runTick(env, t + i * MIN);
  assert.equal(JSON.parse(rows("SELECT state FROM current")[0].state).comps.voice.status, "down");
});
