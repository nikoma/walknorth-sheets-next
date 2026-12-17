# Walknorth Sheets native runtime

The native workbook editor runs on Node.js and BicDB. This folder has its own dependency lockfile and build, independent of the Grist preview.

Start BicDB on loopback.

```sh
bicdb serve ./sheets-data --host 127.0.0.1 --port 55489
```

Build and run the editor with Node 22.

```sh
npm --prefix native ci
npm --prefix native run build
WALKNORTH_BICDB_URL=postgres://bicdb@127.0.0.1:55489/bicdb npm --prefix native start
```

Open [Walknorth Sheets](http://127.0.0.1:8496/). On the local Hub checkout, open **Jump to → Walknorth Sheets** when its development launcher is enabled.

## Workbooks

Import CSV or Excel `.xlsx` files of up to 256 MB. The first row becomes the column headings. Excel worksheets become separate sheets. Imported Excel formula cells use the cached value saved in the file. For new calculations, choose **Add formula column** and enter a TypeScript expression such as `$Quantity * row["Unit price"]`.

Formulas recalculate from the edited row. They support arithmetic, comparisons, conditionals, references to other columns in the row, and the functions `ABS`, `IF`, `MAX`, `MIN`, `ROUND`, and `SUM`. Cells can be edited with a double click or the Enter key. The workbook grid pages through rows from BicDB.

This is a local single-user editor. Workbooks and cell edits persist in BicDB. The original Grist server is available separately for the existing preview and any `.grist` workbooks it contains.

## Verification

```sh
WALKNORTH_BICDB_TEST_URL=postgres://bicdb@127.0.0.1:55489/bicdb npm --prefix native test
```

The database test uses uniquely named workbooks and removes its fixtures after verification.
