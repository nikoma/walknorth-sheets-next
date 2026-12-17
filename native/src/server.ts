import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { readWorkbook } from "./imports.js";
import { InputError, type Cell } from "./model.js";
import { WorkbookStore } from "./store.js";

const port = Number(process.env.PORT ?? 8496);
const connectionString = process.env.WALKNORTH_BICDB_URL;
if (!connectionString) { throw new Error("Set WALKNORTH_BICDB_URL to a BICDB connection URL"); }
const store = new WorkbookStore(connectionString);
await store.initialize();

const assets: Record<string, { path: URL; type: string }> = {
  "/": { path: new URL("../public/index.html", import.meta.url), type: "text/html; charset=utf-8" },
  "/styles.css": { path: new URL("../public/styles.css", import.meta.url), type: "text/css; charset=utf-8" },
  "/client.js": { path: new URL("./client.js", import.meta.url), type: "text/javascript; charset=utf-8" },
};

const server = createServer(async (request, response) => {
  response.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Cache-Control", "no-store");

  try {
    const host = request.headers.host;
    const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!host || !allowedHosts.includes(host)) { throw new InputError("Open the local Sheets address", 403); }
    const origin = request.headers.origin;
    if (origin && !allowedHosts.some(value => origin === `http://${value}`)) {
      throw new InputError("This request came from a different site", 403);
    }
    const url = new URL(request.url ?? "/", `http://${host}`);
    if (request.method === "GET" && Object.hasOwn(assets, url.pathname)) {
      const asset = assets[url.pathname];
      response.writeHead(200, { "Content-Type": asset.type }).end(await readFile(asset.path));
      return;
    }

    const result = await route(request, url);
    response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(result));
  } catch (error) {
    const status = error instanceof InputError ? error.status : 500;
    if (status >= 500) { console.error(error); }
    if (!response.headersSent && !response.destroyed) {
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
        .end(JSON.stringify({ error: error instanceof InputError ? error.message : "Could not complete the request" }));
    }
  }
});

server.listen(port, "127.0.0.1", () => console.log(`Walknorth Sheets is running at http://127.0.0.1:${port}`));

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    server.close(() => { void store.close(); });
  });
}

async function route(request: IncomingMessage, url: URL): Promise<unknown> {
  const [, api, subject, id, action, extra] = url.pathname.split("/");
  const verb = request.method;
  if (api !== "api" || extra !== undefined) { throw new InputError("Page not found", 404); }

  if (subject === "workbooks" && id === "import" && !action && verb === "POST") {
    return importFile(request, url);
  }
  if (subject === "workbooks" && !id && verb === "GET") { return store.list(); }
  if (subject === "workbooks" && !id && verb === "POST") {
    const body = await json(request);
    return store.create(label(body.name, "workbook name"));
  }
  if (subject === "workbooks" && isId(id) && !action && verb === "GET") { return store.sheets(id); }

  if (subject === "sheets" && isId(id)) {
    if (!action && verb === "GET") {
      const start = integer(Number(url.searchParams.get("start") ?? 0));
      const limit = integer(Number(url.searchParams.get("limit") ?? 100));
      if (limit < 1 || limit > 250) { throw new InputError("Request between 1 and 250 rows"); }
      return store.page(id, start, limit);
    }
    if (action === "cell" && verb === "PATCH") {
      const body = await json(request);
      await store.changeCell(id, integer(body.row), label(body.column, "column"), cell(body.value));
      return { ok: true };
    }
    if (action === "columns" && verb === "POST") {
      const body = await json(request);
      const formula = body.formula === undefined || body.formula === "" ? undefined : label(body.formula, "formula", 1024);
      await store.saveColumn(id, {
        id: body.id === undefined ? undefined : label(body.id, "column"),
        name: label(body.name, "column name"),
        formula,
      });
      return { ok: true };
    }
    if (action === "rows" && verb === "POST") {
      return { index: await store.addRow(id) };
    }
  }

  throw new InputError("Endpoint not found", 404);
}

async function importFile(request: IncomingMessage, url: URL) {
  const filename = basename(label(url.searchParams.get("filename"), "file name", 260));
  const extension = extname(filename).toLowerCase();
  if (extension !== ".csv" && extension !== ".xlsx") { throw new InputError("Choose a CSV or Excel .xlsx file"); }
  const limit = 256 * 1024 * 1024;
  if (Number(request.headers["content-length"] ?? 0) > limit) { throw new InputError("The import exceeds 256 MB", 413); }
  const directory = await mkdtemp(join(tmpdir(), "walknorth-sheets-"));
  const path = join(directory, `import${extension}`);
  let bytes = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > limit) { callback(new InputError("The import exceeds 256 MB", 413)); }
      else { callback(null, chunk); }
    },
  });
  try {
    await pipeline(request, limiter, createWriteStream(path, { flags: "wx", mode: 0o600 }));
    return await store.import(basename(filename, extname(filename)) || "Imported workbook", readWorkbook(path, filename));
  } catch (error) {
    if (error instanceof InputError) { throw error; }
    if (error instanceof Error && /CSV_|Zip|central directory|unexpected end/i.test(error.message)) {
      throw new InputError("The file could not be read as a complete CSV or Excel workbook");
    }
    throw error;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function json(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    throw new InputError("Send JSON", 415);
  }
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 16 * 1024) { throw new InputError("Request is too large", 413); }
    chunks.push(chunk);
  }
  try {
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (data !== null && typeof data === "object" && !Array.isArray(data)) { return data as Record<string, unknown>; }
  } catch {
    // Report malformed requests in the same format as other validation failures.
  }
  throw new InputError("Send a JSON object");
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new InputError("Expected a non-negative integer");
  }
  return value;
}

function label(value: unknown, field: string, max = 160): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new InputError(`Enter a valid ${field} of up to ${max} characters`);
  }
  return value.trim();
}

function cell(value: unknown): Cell {
  if (value === null || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value)) ||
      (typeof value === "string" && value.length <= 16000)) { return value; }
  throw new InputError("Enter a number, text, or a boolean");
}

function isId(value: string | undefined): value is string {
  return Boolean(value && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value));
}
