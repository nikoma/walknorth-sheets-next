import { createReadStream } from "node:fs";
import { basename, extname } from "node:path";
import { pipeline } from "node:stream/promises";

import { CsvError, parse } from "csv-parse";
import ExcelJS from "exceljs";

import { InputError, type Cell } from "./model.js";

export interface ImportedSheet {
  name: string;
  rows: AsyncIterable<Cell[]>;
}

export function parseCell(value: string): Cell {
  if (value === "") { return null; }
  if (/^-?(0|[1-9]\d*)(\.\d+)?([Ee][+-]?\d+)?$/.test(value)) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && (!Number.isInteger(numeric) || Number.isSafeInteger(numeric))) { return numeric; }
  }
  if (value.toLowerCase() === "true") { return true; }
  if (value.toLowerCase() === "false") { return false; }
  return value;
}

export async function* readWorkbook(path: string, fileName: string): AsyncGenerator<ImportedSheet> {
  const extension = extname(fileName).toLowerCase();
  if (extension === ".csv") {
    yield { name: basename(fileName, extension), rows: readCsv(path) };
  } else if (extension === ".xlsx") {
    yield* readExcel(path);
  } else {
    throw new InputError("Choose a CSV or Excel .xlsx file");
  }
}

async function* readCsv(path: string): AsyncGenerator<Cell[]> {
  const source = createReadStream(path);
  const parser = parse({ bom: true, skip_empty_lines: true, relax_column_count: true, max_record_size: 1024 * 1024 });
  const drained = pipeline(source, parser);
  // The iterator forwards parse errors, including malformed CSV at end of stream.
  void drained.catch(() => {});
  try {
    let header = true;
    for await (const record of parser) {
      const values = record as string[];
      yield header ? values : values.map(parseCell);
      header = false;
    }
    await drained;
  } catch (error) {
    if (error instanceof CsvError) { throw new InputError(`CSV import failed. ${error.message}`); }
    throw error;
  } finally {
    source.destroy();
    parser.destroy();
  }
}

async function* readExcel(path: string): AsyncGenerator<ImportedSheet> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(path, {
    worksheets: "emit",
    styles: "cache",
    sharedStrings: "cache",
    hyperlinks: "ignore",
  });
  let position = 0;
  try {
    for await (const sheet of reader) {
      position++;
      const name = (sheet as typeof sheet & { name?: string }).name ?? `Sheet ${position}`;
      yield { name, rows: readExcelRows(sheet) };
    }
    return;
  } catch (error) {
    // Some ZIP entry orders leave ExcelJS's streaming reader without the workbook
    // manifest. Its buffered reader indexes the ZIP first and can open those files.
    if (position || !(error instanceof TypeError) || !error.message.includes("reading 'sheets'")) { throw error; }
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path);
  for (const worksheet of workbook.worksheets) {
    const rows = (async function* () {
      for (let index = 1; index <= worksheet.rowCount; index++) { yield worksheet.getRow(index); }
    })();
    yield { name: worksheet.name, rows: readExcelRows(rows) };
  }
}

async function* readExcelRows(sheet: AsyncIterable<ExcelJS.Row>): AsyncGenerator<Cell[]> {
  for await (const row of sheet) {
    yield Array.from({ length: row.cellCount }, (_, index) => excelCell(row.getCell(index + 1).value));
  }
}

function excelCell(value: ExcelJS.CellValue | undefined): Cell {
  if (value == null) { return null; }
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "string") { return value; }
  if (value instanceof Date) { return value.toISOString(); }
  if ("result" in value) { return excelCell(value.result); }
  if ("richText" in value) { return value.richText.map(part => part.text).join(""); }
  if ("text" in value) { return value.text; }
  if ("error" in value) { return value.error; }
  return null;
}
