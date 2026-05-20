import http from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../plugin");
const host = "127.0.0.1";
const port = Number(process.env.PORT || 8765);

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const server = http.createServer((req, res) => {
  const baseHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, baseHeaders);
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://${host}:${port}`);
  const decodedPath = decodeURIComponent(url.pathname);
  const safePath = normalize(decodedPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = join(root, safePath === "/" ? "/extension.js" : safePath);

  if (!filePath.startsWith(root)) {
    res.writeHead(403, baseHeaders);
    res.end("Forbidden");
    return;
  }

  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    res.writeHead(404, {
      ...baseHeaders,
      "Content-Type": "text/plain; charset=utf-8",
    });
    res.end("Not found");
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404, {
      ...baseHeaders,
      "Content-Type": "text/plain; charset=utf-8",
    });
    res.end("Not found");
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    "Content-Type": contentTypes[extname(filePath)] || "application/octet-stream",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
});

server.listen(port, host, () => {
  console.log(`Serving ${root} at http://${host}:${port}/`);
});
