import assert from "node:assert/strict";
import test from "node:test";

import { calculateRows, compileFormula } from "../_build/formula.js";

test("calculates formula columns from edited values and other formula columns", () => {
  const columns = [
    { id: "c1", name: "Units" },
    { id: "c2", name: "Unit price" },
    { id: "c3", name: "Subtotal", formula: '=$Units * row["Unit price"]' },
    { id: "c4", name: "With tax", formula: "ROUND(Subtotal * 1.1, 2)" },
  ];
  assert.deepEqual(calculateRows(columns, [[3, 120], [4, 125]]), [
    { values: [3, 120, 360, 396], errors: {} },
    { values: [4, 125, 500, 550], errors: {} },
  ]);
});

test("rejects arbitrary calls and reports circular references and invalid arithmetic", () => {
  assert.throws(() => compileFormula("process.exit(1)"), /Unsupported/);
  assert.throws(() => compileFormula("globalThis.fetch('https://example.com')"), /Unsupported/);
  assert.throws(() => compileFormula("1 +"), /Invalid/);
  const columns = [
    { id: "c1", name: "First", formula: "Second * 2" },
    { id: "c2", name: "Second", formula: "First + 1" },
    { id: "c3", name: "Zero division", formula: "42 / 0" },
  ];
  assert.deepEqual(calculateRows(columns, [[]])[0], {
    values: [null, null, null],
    errors: { c1: "Circular formula reference", c2: "Circular formula reference", c3: "Division by zero" },
  });
});
