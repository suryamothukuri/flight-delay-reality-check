import type { Table } from "./types";

const decoded = new WeakMap<object, unknown[]>();

/** Turns a {columns, rows} table into records, once per table. */
export function records<Row>(table: Table<Row>): Row[] {
  const known = decoded.get(table);
  if (known) return known as Row[];
  const result = table.rows.map((row) =>
    Object.fromEntries(table.columns.map((column, i) => [column, row[i]])),
  );
  decoded.set(table, result);
  return result as Row[];
}
