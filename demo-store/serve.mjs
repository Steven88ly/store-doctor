/**
 * Tiny static server for the generated demo store. Mirrors Vercel's
 * `cleanUrls`: /products/x serves products/x.html, / serves
 * index.html, anything else missing is a real 404. Supports HEAD
 * with Content-Length (the crawler sizes images that way).
 *
 *   node demo-store/serve.mjs            # serves demo-store/dist on :4321
 *   node demo-store/serve.mjs <dir> <port>
 *
 * Binds to 127.0.0.1 only — this is a local fixture, not a host.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".css": "text/css; charset=utf-8",
};

function resolveFile(root, urlPath) {
  let p;
  try {
    p = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }
  const clean = path.posix.normalize(p).replace(/^\/+/, "").replace(/\/+$/, "");
  if (clean.startsWith("..")) return null;
  const candidates = clean === "" ? ["index.html"] : [clean, `${clean}.html`];
  for (const c of candidates) {
    const abs = path.join(root, c);
    if (!abs.startsWith(path.resolve(root))) return null;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return abs;
  }
  return null;
}

export function startStaticServer(root, port = 4321) {
  const absRoot = path.resolve(root);
  const server = http.createServer((req, res) => {
    const file = resolveFile(absRoot, req.url ?? "/");
    const head = req.method === "HEAD";
    if (!file) {
      const notFound = path.join(absRoot, "404.html");
      const body = fs.existsSync(notFound) ? fs.readFileSync(notFound) : Buffer.from("Not found");
      res.writeHead(404, { "content-type": TYPES[".html"], "content-length": body.length });
      res.end(head ? undefined : body);
      return;
    }
    const body = fs.readFileSync(file);
    res.writeHead(200, {
      "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
      "content-length": body.length,
    });
    res.end(head ? undefined : body);
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = process.argv[2] ?? path.join(here, "dist");
  const port = Number(process.argv[3] ?? 4321);
  startStaticServer(dir, port).then(({ baseUrl }) => {
    console.log(`Demo store serving ${dir} at ${baseUrl}`);
  });
}
