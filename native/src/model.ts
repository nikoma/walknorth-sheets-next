export type Cell = string | number | boolean | null;

export interface Column {
  id: string;
  name: string;
  formula?: string;
}

export interface Workbook {
  id: string;
  name: string;
}

export interface Sheet {
  id: string;
  name: string;
  columns: Column[];
  rowCount: number;
}

export interface GridRow {
  values: Cell[];
  errors: Record<string, string>;
}

export interface GridPage extends Sheet {
  rows: GridRow[];
}

export class InputError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}
