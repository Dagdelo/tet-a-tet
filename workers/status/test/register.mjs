// node --import ./test/register.mjs: maps "cloudflare:sockets" to a stub so worker.mjs loads under node.
import { register } from "node:module";
register("./loader.mjs", import.meta.url);
