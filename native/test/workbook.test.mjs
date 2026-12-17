import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import ExcelJS from "exceljs";
import { Pool } from "pg";

import { readWorkbook } from "../_build/imports.js";
import { WorkbookStore } from "../_build/store.js";

const databaseUrl = process.env.WALKNORTH_BICDB_TEST_URL;

test("imports both formats, preserves simultaneous edits, and publishes complete workbooks", {
  skip: !databaseUrl,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), "walknorth-workbook-test-"));
  const csv = join(dir, "items.csv");
  const invalid = join(dir, "invalid.csv");
  const xlsx = join(dir, "multi.xlsx");
  const prefix = `test-${randomUUID()}`;
  let store = new WorkbookStore(databaseUrl);
  const pool = new Pool({ connectionString: databaseUrl });

  try {
    await store.initialize();
    await writeFile(csv, 'Item,Quantity,Unit price,Code\n"Coffee, dark",3,120,0007\n');
    const item = await store.import(prefix + "-csv", readWorkbook(csv, "Items.csv"));
    const [items] = await store.sheets(item.id);
    await store.saveColumn(items.id, { name: "Total", formula: '$Quantity * row["Unit price"]' });
    await Promise.all([
      store.changeCell(items.id, 0, "c2", 4),
      store.changeCell(items.id, 0, "c3", 125),
    ]);
    await store.close();
    store = new WorkbookStore(databaseUrl);
    assert.deepEqual((await store.page(items.id, 0, 100)).rows[0].values, ["Coffee, dark", 4, 125, "0007", 500]);

    const excel = new ExcelJS.Workbook();
    excel.addWorksheet("Budget").addRows([["Item", "Cost"], ["Coffee", 125]]);
    excel.addWorksheet("Rates").addRows([["Category", "Rate"], ["Partner", 0.5]]);
    await excel.xlsx.writeFile(xlsx);
    const multi = await store.import(prefix + "-excel", readWorkbook(xlsx, "Multiple.xlsx"));
    assert.deepEqual((await store.sheets(multi.id)).map(sheet => sheet.name), ["Budget", "Rates"]);

    await writeFile(invalid, 'Name,Cost\nCoffee,125\n"unterminated');
    await assert.rejects(store.import(prefix + "-invalid", readWorkbook(invalid, "Invalid.csv")), /CSV import failed/);
    assert.equal((await store.list()).some(book => book.name === prefix + "-invalid"), false);
    const { rows } = await pool.query("SELECT id FROM wn_workbooks WHERE name = $1", [prefix + "-invalid"]);
    assert.equal(rows.length, 0);
  } finally {
    try {
      await pool.query("DELETE FROM wn_workbooks WHERE name LIKE $1", [prefix + "-%"]);
    } finally {
      await store.close();
      await pool.end();
      await rm(dir, { recursive: true, force: true });
    }
  }
});
