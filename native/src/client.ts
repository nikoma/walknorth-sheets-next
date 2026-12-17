import type { Cell, Column, GridPage, Sheet, Workbook } from "./model.js";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const file = $<HTMLInputElement>("file");
const newDialog = $<HTMLDialogElement>("new-dialog");
const columnDialog = $<HTMLDialogElement>("column-dialog");
const grid = $<HTMLTableElement>("grid");
const format = new Intl.NumberFormat();
const pageSize = 100;

let books: Workbook[] = [];
let workbook: Workbook | undefined;
let sheets: Sheet[] = [];
let sheetId: string | undefined;
let visiblePage: GridPage | undefined;
let start = 0;
let loadSequence = 0;
let editingColumn: Column | undefined;

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) { throw new Error(result.error || "The request failed"); }
  return result as T;
}

function send<T>(path: string, method: string, body: unknown): Promise<T> {
  return api<T>(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function status(message = "", error = false) {
  const output = $("status");
  output.textContent = message;
  output.toggleAttribute("data-error", error);
}

function report(error: unknown) {
  status(error instanceof Error ? error.message : "Could not complete the request", true);
}

function button(text: string, action: () => void, className?: string) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = text;
  if (className) { element.className = className; }
  element.onclick = action;
  return element;
}

function renderNav() {
  $("workbooks").replaceChildren(...books.map(book => {
    const entry = button(book.name, () => { void openWorkbook(book).catch(report); }, "workbook-link");
    entry.title = book.name;
    if (workbook?.id === book.id) { entry.setAttribute("aria-current", "true"); }
    return entry;
  }));

  $("sheets").replaceChildren(...sheets.map(sheet => {
    const tab = button(sheet.name, () => { void openSheet(sheet.id).catch(report); });
    if (sheet.id === sheetId) { tab.setAttribute("aria-current", "true"); }
    return tab;
  }));
}

async function openWorkbook(next: Workbook) {
  const sequence = ++loadSequence;
  const nextSheets = await api<Sheet[]>(`/api/workbooks/${next.id}`);
  if (sequence !== loadSequence) { return; }
  workbook = next;
  sheets = nextSheets;
  $("title").textContent = next.name;
  $("empty").hidden = true;
  $("workbook").hidden = false;
  window.history.replaceState(null, "", `/?workbook=${next.id}`);
  await openSheet(nextSheets[0].id);
}

async function openSheet(nextId: string) {
  sheetId = nextId;
  start = 0;
  visiblePage = undefined;
  grid.tHead!.replaceChildren();
  grid.tBodies[0].replaceChildren();
  renderNav();
  await loadPage();
}

async function loadPage() {
  if (!sheetId) { return; }
  const sequence = ++loadSequence;
  const page = await api<GridPage>(`/api/sheets/${sheetId}?start=${start}&limit=${pageSize}`);
  if (sequence !== loadSequence) { return; }
  visiblePage = page;
  renderGrid(page);
}

function renderGrid(page: GridPage) {
  $("count").textContent = `${format.format(page.rowCount)} rows · ${format.format(page.columns.length)} columns`;
  $("range").textContent = page.rowCount ? `${format.format(start + 1)}–${format.format(start + page.rows.length)} of ${format.format(page.rowCount)}` : "0 rows";
  $<HTMLButtonElement>("previous").disabled = start === 0;
  $<HTMLButtonElement>("next").disabled = start + pageSize >= page.rowCount;
  const header = document.createElement("tr");
  const numberHeader = document.createElement("th");
  numberHeader.scope = "col";
  numberHeader.textContent = "#";
  header.append(numberHeader);
  for (const column of page.columns) {
    const heading = document.createElement("th");
    heading.scope = "col";
    const edit = button(column.name, () => openColumn(column));
    edit.title = column.formula ? `Edit formula for ${column.name}` : `Edit column ${column.name}`;
    heading.append(edit);
    header.append(heading);
  }
  grid.tHead!.replaceChildren(header);
  grid.tBodies[0].replaceChildren(...page.rows.map((record, position) => {
    const row = document.createElement("tr");
    const rowNumber = start + position;
    const number = document.createElement("th");
    number.scope = "row";
    number.textContent = format.format(rowNumber + 1);
    row.append(number);
    page.columns.forEach((column, index) => {
      const cell = row.insertCell();
      const error = record.errors[column.id];
      const value = record.values[index];
      cell.textContent = error ? "#ERROR" : (value == null ? "" : String(value));
      if (column.formula) {
        cell.setAttribute("data-formula", "");
        cell.title = error ?? column.formula;
        cell.toggleAttribute("data-error", Boolean(error));
      } else {
        cell.tabIndex = 0;
        cell.ondblclick = () => editCell(cell, page.id, rowNumber, column, value);
        cell.onkeydown = event => {
          if (event.target === cell && event.key === "Enter") {
            event.preventDefault();
            editCell(cell, page.id, rowNumber, column, value);
          }
        };
      }
    });
    return row;
  }));
}

function editCell(element: HTMLTableCellElement, currentSheet: string, row: number, column: Column, value: Cell) {
  if (element.querySelector("input")) { return; }
  const editor = document.createElement("input");
  editor.setAttribute("aria-label", `${column.name}, row ${row + 1}`);
  const initial = value == null ? "" : String(value);
  editor.value = initial;
  element.replaceChildren(editor);
  editor.focus();
  editor.select();
  let cancelled = false;
  editor.onkeydown = event => {
    if (event.key === "Escape") { cancelled = true; editor.blur(); }
    if (event.key === "Enter") { editor.blur(); }
  };
  editor.onblur = async () => {
    const valueText = editor.value;
    element.textContent = cancelled ? initial : valueText;
    if (cancelled || valueText === initial) { return; }
    try {
      await send(`/api/sheets/${currentSheet}/cell`, "PATCH", {
        row, column: column.id, value: cast(valueText, value),
      });
      if (sheetId === currentSheet) { await loadPage(); }
      status();
    } catch (error) {
      element.textContent = initial;
      report(error);
    }
  };
}

function cast(text: string, previous: Cell): Cell {
  if (!text) { return null; }
  if (typeof previous === "string") { return text; }
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) && Number.isFinite(Number(text))) { return Number(text); }
  if (text === "true" || text === "false") { return text === "true"; }
  return text;
}

function openColumn(column?: Column, formula = Boolean(column?.formula)) {
  if (!visiblePage) { return; }
  editingColumn = column;
  $("column-title").textContent = column ? "Edit column" : formula ? "Add formula column" : "Add column";
  $<HTMLInputElement>("column-name").value = column?.name ?? "";
  $("formula-field").hidden = !formula;
  $<HTMLInputElement>("formula").value = column?.formula ?? "";
  $<HTMLInputElement>("formula").required = formula;
  $("column-error").textContent = "";
  columnDialog.showModal();
}

$("add-column").onclick = () => openColumn();
$("add-formula").onclick = () => openColumn(undefined, true);
$("column-cancel").onclick = () => columnDialog.close();
$("column-form").onsubmit = async event => {
  event.preventDefault();
  if (!sheetId) { return; }
  try {
    await send(`/api/sheets/${sheetId}/columns`, "POST", {
      id: editingColumn?.id,
      name: $<HTMLInputElement>("column-name").value,
      formula: $("formula-field").hidden ? undefined : $<HTMLInputElement>("formula").value,
    });
    columnDialog.close();
    await loadPage();
  } catch (error) {
    $("column-error").textContent = error instanceof Error ? error.message : "Could not save the column";
  }
};

$("add-row").onclick = async () => {
  if (!sheetId) { return; }
  try {
    const row = await send<{ index: number }>(`/api/sheets/${sheetId}/rows`, "POST", {});
    start = Math.floor(row.index / pageSize) * pageSize;
    await loadPage();
    grid.tBodies[0].lastElementChild?.scrollIntoView({ block: "nearest" });
  } catch (error) {
    report(error);
  }
};

$("next").onclick = () => { start += pageSize; void loadPage().catch(report); };
$("previous").onclick = () => { start = Math.max(0, start - pageSize); void loadPage().catch(report); };
const showNew = () => { $<HTMLInputElement>("workbook-name").value = ""; newDialog.showModal(); };
$("new").onclick = showNew;
$("empty-new").onclick = showNew;
$("new-cancel").onclick = () => newDialog.close();
$("new-form").onsubmit = async event => {
  event.preventDefault();
  try {
    const next = await send<Workbook>("/api/workbooks", "POST", { name: $<HTMLInputElement>("workbook-name").value });
    books = [next, ...books];
    newDialog.close();
    await openWorkbook(next);
    status();
  } catch (error) {
    report(error);
  }
};

file.onchange = async () => {
  const item = file.files?.[0];
  if (!item) { return; }
  if (item.size > 256 * 1024 * 1024) { status("The import exceeds 256 MB", true); file.value = ""; return; }
  file.disabled = true;
  status(`Importing ${item.name}…`);
  try {
    const next = await api<Workbook>(`/api/workbooks/import?filename=${encodeURIComponent(item.name)}`, {
      method: "POST", body: item,
    });
    books = [next, ...books];
    await openWorkbook(next);
    status(`Imported ${item.name}`);
  } catch (error) {
    report(error);
  } finally {
    file.disabled = false;
    file.value = "";
  }
};

async function startApp() {
  books = await api<Workbook[]>("/api/workbooks");
  renderNav();
  const requested = new URL(location.href).searchParams.get("workbook");
  const first = books.find(book => book.id === requested) ?? books[0];
  if (first) { await openWorkbook(first); }
}

void startApp().catch(report);
