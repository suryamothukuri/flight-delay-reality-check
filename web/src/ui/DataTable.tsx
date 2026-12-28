import type { ReactNode } from "react";

interface Props {
  caption: string;
  columns: string[];
  rows: { key: string; cells: ReactNode[]; onSelect?: () => void }[];
}

/** The numbers behind a chart, for screen readers, keyboards and anyone who prefers a table. */
export function DataTable({ caption, columns, rows }: Props) {
  return (
    <details className="data-table">
      <summary>Show the numbers as a table</summary>
      <div className="table-scroll" tabIndex={0} role="region" aria-label={caption}>
        <table>
          <caption>{caption}</caption>
          <thead>
            <tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                {row.cells.map((cell, i) =>
                  i === 0 ? (
                    <th key={i} scope="row">
                      {row.onSelect ? <button type="button" className="link" onClick={row.onSelect}>{cell}</button> : cell}
                    </th>
                  ) : (
                    <td key={i}>{cell}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
