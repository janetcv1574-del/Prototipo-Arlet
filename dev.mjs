// Servidor local de Arlet: arma la versión web y la sirve en http://localhost:3000
// Uso:  npm run dev
// La IA funciona si tienes ANTHROPIC_API_KEY en .env.local (opcional).
import http from "node:http";
import fs from "node:fs";
import { execSync } from "node:child_process";

if (fs.existsSync(".env.local")) {
  for (const linea of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
    const m = linea.match(/^([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
execSync("sh build-web.sh", { stdio:"inherit" });
const { default: ia } = await import("./api/ia.js");
const PUERTO = Number(process.env.PORT || 3000);

http.createServer(async (req, res) => {
  if (req.url.startsWith("/api/ia")) {
    let cuerpo = ""; for await (const c of req) cuerpo += c;
    const r = { status:c => { res.statusCode = c; return r; }, json:o => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); return r; }, setHeader:(k, v) => res.setHeader(k, v) };
    return ia({ method:req.method, headers:req.headers, body:cuerpo }, r);
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(fs.readFileSync("public/index.html"));
}).listen(PUERTO, () => console.log(`Arlet está en http://localhost:${PUERTO}`));
