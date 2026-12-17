import { randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

import { Pool, type PoolClient } from "pg";

import { calculateRows, compileFormula } from "./formula.js";
import type { ImportedSheet } from "./imports.js";
import { InputError, type Cell, type Column, type GridPage, type Sheet, type Workbook } from "./model.js";

const ROWS_PER_CHUNK = 1024;
const MAX_CHUNK_BYTES = 12 * 1024 * 1024;
const MAX_COLUMNS = 256;

interface StoredSheet {
  id: string;
  name: string;
  columns_json: string;
  row_count: number;
}

export class WorkbookStore {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
    this.pool.on("error", error => console.warn("BICDB connection error", error.message));
  }

  async initialize(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS wn_workbooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        ready BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS wn_worksheets (
        id TEXT PRIMARY KEY,
        workbook_id TEXT NOT NULL REFERENCES wn_workbooks(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        name TEXT NOT NULL,
        columns_json TEXT NOT NULL,
        row_count INTEGER NOT NULL,
        UNIQUE (workbook_id, position)
      )
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS wn_worksheet_rows (
        sheet_id TEXT NOT NULL REFERENCES wn_worksheets(id) ON DELETE CASCADE,
        part INTEGER NOT NULL,
        payload BYTEA NOT NULL,
        PRIMARY KEY (sheet_id, part)
      )
    `);
  }

  async list(): Promise<Workbook[]> {
    const { rows } = await this.pool.query<Workbook>(
      "SELECT id, name FROM wn_workbooks WHERE ready = TRUE ORDER BY created_at DESC, id",
    );
    return rows;
  }

  async sheets(workbookId: string): Promise<Sheet[]> {
    const { rows } = await this.pool.query<StoredSheet>(`
      SELECT sheets.id, sheets.name, sheets.columns_json, sheets.row_count
      FROM wn_worksheets AS sheets JOIN wn_workbooks AS books ON books.id = sheets.workbook_id
      WHERE books.id = $1 AND books.ready = TRUE ORDER BY sheets.position
    `, [workbookId]);
    if (!rows.length) { throw new InputError("Workbook not found", 404); }
    return rows.map(sheet);
  }

  async create(name: string): Promise<Workbook> {
    return this.import(name, [{
      name: "Sheet 1",
      rows: (async function* () { yield ["A", "B", "C"]; })(),
    }]);
  }

  async import(name: string, sheets: AsyncIterable<ImportedSheet> | Iterable<ImportedSheet>): Promise<Workbook> {
    const workbookId = randomUUID();
    await this.pool.query("INSERT INTO wn_workbooks (id, name) VALUES ($1, $2)", [workbookId, name]);
    let position = 0;
    try {
      for await (const input of sheets) {
        let sheetId: string | undefined;
        let columns: Column[] = [];
        let count = 0;
        let buffer: Cell[][] = [];
        for await (const row of input.rows) {
          if (!sheetId) {
            sheetId = randomUUID();
            columns = makeColumns(row);
            await this.pool.query(`
              INSERT INTO wn_worksheets (id, workbook_id, position, name, columns_json, row_count)
              VALUES ($1, $2, $3, $4, $5, 0)
            `, [sheetId, workbookId, position++, input.name || "Sheet", JSON.stringify(columns)]);
            continue;
          }
          if (row.length > columns.length) {
            columns = extendColumns(columns, row.length);
          }
          buffer.push(row);
          if (buffer.length === ROWS_PER_CHUNK) {
            await this.insertChunk(this.pool, sheetId, Math.floor(count / ROWS_PER_CHUNK), buffer);
            count += buffer.length;
            buffer = [];
          }
        }
        if (!sheetId) { continue; }
        if (buffer.length) {
          await this.insertChunk(this.pool, sheetId, Math.floor(count / ROWS_PER_CHUNK), buffer);
          count += buffer.length;
        }
        await this.pool.query(
          "UPDATE wn_worksheets SET columns_json = $2, row_count = $3 WHERE id = $1",
          [sheetId, JSON.stringify(columns), count],
        );
      }
      if (!position) { throw new InputError("The file contains no sheets with data"); }
      await this.pool.query("UPDATE wn_workbooks SET ready = TRUE WHERE id = $1", [workbookId]);
      return { id: workbookId, name };
    } catch (error) {
      await this.pool.query("DELETE FROM wn_workbooks WHERE id = $1 AND ready = FALSE", [workbookId]);
      throw error;
    }
  }

  async page(sheetId: string, start: number, limit: number): Promise<GridPage> {
    const current = await this.getSheet(this.pool, sheetId);
    const first = Math.floor(start / ROWS_PER_CHUNK);
    const last = Math.floor((start + limit - 1) / ROWS_PER_CHUNK);
    const { rows } = await this.pool.query<{ payload: Buffer }>(`
      SELECT payload FROM wn_worksheet_rows WHERE sheet_id = $1 AND part BETWEEN $2 AND $3 ORDER BY part
    `, [sheetId, first, last]);
    const offset = start % ROWS_PER_CHUNK;
    const values = rows.flatMap(row => decodeRows(row.payload)).slice(offset, offset + limit);
    return { ...current, rows: calculateRows(current.columns, values) };
  }

  async changeCell(sheetId: string, row: number, columnId: string, value: Cell): Promise<void> {
    await this.transaction(async client => {
      const current = await this.getSheet(client, sheetId, true);
      const index = current.columns.findIndex(column => column.id === columnId);
      if (row >= current.rowCount || index < 0) { throw new InputError("Cell not found", 404); }
      if (current.columns[index].formula) { throw new InputError("Formula cells are calculated from the column expression"); }
      const part = Math.floor(row / ROWS_PER_CHUNK);
      const rows = await this.getChunk(client, sheetId, part);
      const target = rows[row % ROWS_PER_CHUNK];
      if (!target) { throw new InputError("Row not found", 404); }
      target[index] = value;
      await this.writeChunk(client, sheetId, part, rows);
    });
  }

  async addRow(sheetId: string): Promise<number> {
    return this.transaction(async client => {
      const current = await this.getSheet(client, sheetId, true);
      const index = current.rowCount;
      const part = Math.floor(index / ROWS_PER_CHUNK);
      if (index % ROWS_PER_CHUNK === 0) {
        await this.insertChunk(client, sheetId, part, [[]]);
      } else {
        const rows = await this.getChunk(client, sheetId, part);
        rows.push([]);
        await this.writeChunk(client, sheetId, part, rows);
      }
      await client.query("UPDATE wn_worksheets SET row_count = $2 WHERE id = $1", [sheetId, index + 1]);
      return index;
    });
  }

  async saveColumn(sheetId: string, changes: { id?: string; name: string; formula?: string }): Promise<void> {
    if (changes.formula) { compileFormula(changes.formula); }
    await this.transaction(async client => {
      const current = await this.getSheet(client, sheetId, true);
      const columns = current.columns;
      if (columns.some(column => column.id !== changes.id && column.name === changes.name)) {
        throw new InputError("A column already has that name");
      }
      if (changes.id) {
        const column = columns.find(value => value.id === changes.id);
        if (!column) { throw new InputError("Column not found", 404); }
        column.name = changes.name;
        column.formula = changes.formula;
      } else {
        if (columns.length >= MAX_COLUMNS) { throw new InputError("This sheet has reached its column limit"); }
        columns.push({ id: `c${columns.length + 1}`, name: changes.name, formula: changes.formula });
      }
      await client.query("UPDATE wn_worksheets SET columns_json = $2 WHERE id = $1", [sheetId, JSON.stringify(columns)]);
    });
  }

  close(): Promise<void> {
    return this.pool.end();
  }

  private async getSheet(db: Pool | PoolClient, id: string, lock = false): Promise<Sheet> {
    const { rows: [row] } = await db.query<StoredSheet>(`
      SELECT id, name, columns_json, row_count FROM wn_worksheets
      WHERE id = $1 AND workbook_id IN (SELECT id FROM wn_workbooks WHERE ready = TRUE)
      ${lock ? "FOR UPDATE" : ""}
    `, [id]);
    if (!row) { throw new InputError("Sheet not found", 404); }
    return sheet(row);
  }

  private async getChunk(client: PoolClient, id: string, part: number): Promise<Cell[][]> {
    const { rows: [row] } = await client.query<{ payload: Buffer }>(
      "SELECT payload FROM wn_worksheet_rows WHERE sheet_id = $1 AND part = $2", [id, part],
    );
    if (!row) { throw new Error("Stored workbook rows are missing"); }
    return decodeRows(row.payload);
  }

  private async insertChunk(db: Pool | PoolClient, id: string, part: number, rows: Cell[][]): Promise<void> {
    await db.query(
      "INSERT INTO wn_worksheet_rows (sheet_id, part, payload) VALUES ($1, $2, $3)", [id, part, encodeRows(rows)],
    );
  }

  private async writeChunk(db: PoolClient, id: string, part: number, rows: Cell[][]): Promise<void> {
    await db.query(
      "UPDATE wn_worksheet_rows SET payload = $3 WHERE sheet_id = $1 AND part = $2", [id, part, encodeRows(rows)],
    );
  }

  private async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query("BEGIN");
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { discard = true; }
      throw error;
    } finally {
      client.release(discard);
    }
  }
}

function sheet(row: StoredSheet): Sheet {
  return { id: row.id, name: row.name, columns: JSON.parse(row.columns_json), rowCount: row.row_count };
}

function makeColumns(headers: Cell[]): Column[] {
  const names = new Set<string>();
  assertColumnCount(headers.length);
  return headers.map((header, index) => {
    const base = String(header ?? "").trim() || `Column ${index + 1}`;
    let name = base;
    for (let suffix = 2; names.has(name); suffix++) { name = `${base} (${suffix})`; }
    names.add(name);
    return { id: `c${index + 1}`, name };
  });
}

function extendColumns(columns: Column[], length: number): Column[] {
  assertColumnCount(length);
  const padding = Array<Cell>(length - columns.length).fill(null);
  const defaults = makeColumns([...columns.map(column => column.name), ...padding]);
  return [...columns, ...defaults.slice(columns.length)];
}

function assertColumnCount(length: number): void {
  if (length > MAX_COLUMNS) { throw new InputError(`Sheets support up to ${MAX_COLUMNS} columns`); }
}

function encodeRows(rows: Cell[][]): Buffer {
  const bytes = Buffer.from(JSON.stringify(rows));
  if (bytes.length > MAX_CHUNK_BYTES) { throw new InputError("A group of rows contains too much data"); }
  return gzipSync(bytes);
}

function decodeRows(data: Buffer): Cell[][] {
  return JSON.parse(gunzipSync(data, { maxOutputLength: MAX_CHUNK_BYTES }).toString("utf8"));
}
