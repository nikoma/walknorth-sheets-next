import ts from "typescript";

import { InputError, type Cell, type Column, type GridRow } from "./model.js";

type ReadCell = (name: string) => Cell;
type Expression = (read: ReadCell) => Cell;

const functions = new Map<string, (args: Cell[]) => Cell>([
  ["SUM", args => args.reduce<number>((sum, value) => sum + number(value), 0)],
  ["MIN", args => Math.min(...args.map(number))],
  ["MAX", args => Math.max(...args.map(number))],
  ["ABS", args => Math.abs(number(args[0]))],
  ["ROUND", args => {
    const digits = number(args[1] ?? 0);
    if (!Number.isInteger(digits) || digits < 0 || digits > 15) {
      throw new InputError("ROUND expects between 0 and 15 decimal places");
    }
    return Number(number(args[0]).toFixed(digits));
  }],
]);

function number(value: Cell | undefined): number {
  if (typeof value === "number") { return value; }
  if (value === null) { return 0; }
  throw new InputError("Expected a number");
}

function binary(operator: ts.SyntaxKind, left: Expression, right: Expression): Expression {
  switch (operator) {
    case ts.SyntaxKind.AmpersandAmpersandToken: return read => left(read) && right(read);
    case ts.SyntaxKind.BarBarToken: return read => left(read) || right(read);
    case ts.SyntaxKind.QuestionQuestionToken: return read => left(read) ?? right(read);
    case ts.SyntaxKind.EqualsEqualsEqualsToken: return read => left(read) === right(read);
    case ts.SyntaxKind.ExclamationEqualsEqualsToken: return read => left(read) !== right(read);
    case ts.SyntaxKind.PlusToken: return read => {
      const a = left(read);
      const b = right(read);
      return typeof a === "string" || typeof b === "string" ? String(a ?? "") + String(b ?? "") : number(a) + number(b);
    };
    case ts.SyntaxKind.MinusToken: return read => number(left(read)) - number(right(read));
    case ts.SyntaxKind.AsteriskToken: return read => number(left(read)) * number(right(read));
    case ts.SyntaxKind.SlashToken: return read => {
      const denominator = number(right(read));
      if (!denominator) { throw new InputError("Division by zero"); }
      return number(left(read)) / denominator;
    };
    case ts.SyntaxKind.PercentToken: return read => number(left(read)) % number(right(read));
    case ts.SyntaxKind.AsteriskAsteriskToken: return read => number(left(read)) ** number(right(read));
    case ts.SyntaxKind.LessThanToken: return read => number(left(read)) < number(right(read));
    case ts.SyntaxKind.LessThanEqualsToken: return read => number(left(read)) <= number(right(read));
    case ts.SyntaxKind.GreaterThanToken: return read => number(left(read)) > number(right(read));
    case ts.SyntaxKind.GreaterThanEqualsToken: return read => number(left(read)) >= number(right(read));
    default: throw new InputError("Unsupported formula operator");
  }
}

export function compileFormula(source: string): Expression {
  const expression = source.trim().replace(/^=\s*/, "");
  if (!expression || source.length > 1024) { throw new InputError("Enter an expression of up to 1,024 characters"); }
  const file = ts.createSourceFile("formula.ts", expression, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const [statement] = file.statements;
  if (file.statements.length !== 1 || !ts.isExpressionStatement(statement)) {
    throw new InputError("Enter a single TypeScript expression");
  }

  function compile(node: ts.Node, depth = 0): Expression {
    if (depth > 32 || node.getWidth(file) === 0 || node.flags & ts.NodeFlags.ThisNodeHasError) {
      throw new InputError("Invalid or overly nested expression");
    }
    const next = (child: ts.Node) => compile(child, depth + 1);
    if (ts.isParenthesizedExpression(node)) { return next(node.expression); }
    if (ts.isStringLiteral(node)) { return () => node.text; }
    if (ts.isNumericLiteral(node)) { return () => Number(node.text); }
    if (node.kind === ts.SyntaxKind.TrueKeyword) { return () => true; }
    if (node.kind === ts.SyntaxKind.FalseKeyword) { return () => false; }
    if (node.kind === ts.SyntaxKind.NullKeyword) { return () => null; }
    if (ts.isIdentifier(node)) { return read => read(node.text.startsWith("$") ? node.text.slice(1) : node.text); }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "row") {
      return read => read(node.name.text);
    }
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "row" &&
        ts.isStringLiteral(node.argumentExpression)) {
      const key = node.argumentExpression.text;
      return read => read(key);
    }
    if (ts.isBinaryExpression(node)) {
      return binary(node.operatorToken.kind, next(node.left), next(node.right));
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const value = next(node.operand);
      if (node.operator === ts.SyntaxKind.ExclamationToken) { return read => !value(read); }
      if (node.operator === ts.SyntaxKind.MinusToken) { return read => -number(value(read)); }
      if (node.operator === ts.SyntaxKind.PlusToken) { return read => number(value(read)); }
    }
    if (ts.isConditionalExpression(node)) {
      const condition = next(node.condition);
      const whenTrue = next(node.whenTrue);
      const whenFalse = next(node.whenFalse);
      return read => condition(read) ? whenTrue(read) : whenFalse(read);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && !node.typeArguments) {
      const args = node.arguments.map(next);
      if (node.expression.text === "IF" && args.length === 3) {
        return read => args[0](read) ? args[1](read) : args[2](read);
      }
      const fn = functions.get(node.expression.text);
      if (fn) { return read => fn(args.map(arg => arg(read))); }
    }
    throw new InputError("Unsupported formula syntax");
  }

  return compile(statement.expression);
}

export function calculateRows(columns: Column[], rows: Cell[][]): GridRow[] {
  const names = new Map(columns.map((column, index) => [column.name, index]));
  const ids = new Map(columns.map((column, index) => [column.id, index]));
  const formulas = columns.map(column => column.formula ? compileFormula(column.formula) : undefined);
  return rows.map(row => {
    const values = columns.map((_, index) => row[index] ?? null);
    const errors: Record<string, string> = {};
    const evaluating = new Set<number>();
    const completed = new Set<number>();

    const readValue = (index: number): Cell => {
      const formula = formulas[index];
      if (!formula) { return values[index]; }
      if (completed.has(index)) { return values[index]; }
      if (evaluating.has(index)) { throw new InputError("Circular formula reference"); }
      evaluating.add(index);
      try {
        const value = formula(name => {
          const reference = names.get(name) ?? ids.get(name);
          if (reference === undefined) { throw new InputError(`Unknown column "${name}"`); }
          return readValue(reference);
        });
        if (typeof value === "number" && !Number.isFinite(value)) { throw new InputError("Invalid numeric result"); }
        values[index] = value;
        completed.add(index);
        return value;
      } finally {
        evaluating.delete(index);
      }
    };

    columns.forEach((column, index) => {
      if (!column.formula) { return; }
      try {
        readValue(index);
      } catch (error) {
        errors[column.id] = error instanceof Error ? error.message : "Formula error";
        values[index] = null;
      }
    });
    return { values, errors };
  });
}
