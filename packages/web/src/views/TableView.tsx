import type { TableView as Table } from "@studio/plugin-api";

export function TableView({ columns, rows }: Pick<Table, "columns" | "rows">) {
  if (rows.length === 0) return <p className="empty">Nada para mostrar.</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>{columns.map((column, index) => <th key={index}>{column}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className={typeof cell === "number" ? "number" : undefined}>{cell ?? "–"}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
