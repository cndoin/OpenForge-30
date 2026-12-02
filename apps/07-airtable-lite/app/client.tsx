"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Plus,
  Trash2,
  Table2,
  Search,
  X,
  AlertTriangle,
  Check,
  Hash,
  Calendar,
  ChevronDown,
  ListChecks,
} from "lucide-react";

type ColumnType = "text" | "number" | "select" | "checkbox" | "date";

interface Column {
  id: string;
  name: string;
  type: ColumnType;
  options?: string[];
}

interface TableMeta {
  id: number;
  name: string;
  columns: Column[];
  row_count: number;
}

interface Record_ {
  id: number;
  data: Record<string, string | number | boolean>;
}

const TYPE_ICON: Record<ColumnType, React.ReactNode> = {
  text: <span className="text-[9px]">Abc</span>,
  number: <Hash size={10} />,
  select: <ListChecks size={10} />,
  checkbox: <Check size={10} />,
  date: <Calendar size={10} />,
};

export default function Client() {
  const [tables, setTables] = useState<TableMeta[]>([]);
  const [active, setActive] = useState<TableMeta | null>(null);
  const [records, setRecords] = useState<Record_[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [newTableName, setNewTableName] = useState("");
  const [showNewTable, setShowNewTable] = useState(false);
  const [savedCell, setSavedCell] = useState<string | null>(null);

  const saveTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const loadTables = useCallback(async () => {
    const r = await fetch("/api/tables", { cache: "no-store" });
    if (!r.ok) return [];
    const data = await r.json();
    setTables(data.tables ?? []);
    return data.tables as TableMeta[];
  }, []);

  const loadTable = useCallback(async (id: number) => {
    const r = await fetch(`/api/tables/${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setActive({ ...data.table, row_count: data.records.length });
    setRecords(data.records ?? []);
  }, []);

  useEffect(() => {
    loadTables().then((list) => {
      if (list.length && active === null) loadTable(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadTables, loadTable]);

  async function createTable() {
    const name = newTableName.trim();
    if (!name) return;
    setError(null);
    const r = await fetch("/api/tables", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        columns: [
          { id: "name", name: "Name", type: "text" },
          { id: "status", name: "Status", type: "select", options: ["todo", "doing", "done"] },
          { id: "estimate", name: "Estimate", type: "number" },
          { id: "done", name: "Done", type: "checkbox" },
        ],
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create table");
      return;
    }
    setNewTableName("");
    setShowNewTable(false);
    await loadTables();
    await loadTable(data.table.id);
  }

  async function addColumn(type: ColumnType) {
    if (!active) return;
    const id = `c${Date.now().toString(36)}`;
    const next: Column[] = [
      ...active.columns,
      {
        id,
        name: `Field ${active.columns.length + 1}`,
        type,
        ...(type === "select" ? { options: ["option 1", "option 2"] } : {}),
      },
    ];
    const r = await fetch(`/api/tables/${active.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ columns: next }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not add column");
      return;
    }
    await loadTables();
    await loadTable(active.id);
  }

  async function dropColumn(columnId: string) {
    if (!active) return;
    if (active.columns.length <= 1) {
      setError("a table needs at least one column");
      return;
    }
    if (!confirm("Delete this column and all its values?")) return;
    const next = active.columns.filter((c) => c.id !== columnId);
    const r = await fetch(`/api/tables/${active.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ columns: next }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not drop column");
      return;
    }
    await loadTable(active.id);
  }

  async function addRow() {
    if (!active) return;
    const r = await fetch(`/api/tables/${active.id}/records`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: {} }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not add row");
      return;
    }
    const data = await r.json();
    setRecords((rs) => [...rs, data.record]);
  }

  async function deleteRow(id: number) {
    await fetch(`/api/records/${id}`, { method: "DELETE" });
    setRecords((rs) => rs.filter((r) => r.id !== id));
  }

  function editCell(recordId: number, columnId: string, value: unknown) {
    // optimistic update, then a debounced write so typing in a cell does not
    // produce one request per character
    setRecords((rs) =>
      rs.map((r) =>
        r.id === recordId ? { ...r, data: { ...r.data, [columnId]: value as never } } : r
      )
    );

    const key = `${recordId}:${columnId}`;
    const timers = saveTimers.current;
    const existing = timers.get(key);
    if (existing) clearTimeout(existing);

    timers.set(
      key,
      setTimeout(async () => {
        const r = await fetch(`/api/records/${recordId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data: { [columnId]: value } }),
        });
        if (!r.ok) {
          setError((await r.json()).error ?? "could not save cell");
          return;
        }
        const data = await r.json();
        // replace with the server's version, which has coerced the value
        setRecords((rs) =>
          rs.map((row) => (row.id === recordId ? data.record : row))
        );
        setSavedCell(key);
        setTimeout(() => setSavedCell(null), 1200);
        timers.delete(key);
      }, 400)
    );
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return records;
    return records.filter((r) =>
      Object.values(r.data).some((v) => String(v).toLowerCase().includes(q))
    );
  }, [records, query]);

  async function deleteTable(id: number) {
    if (!confirm("Delete this table and all its rows?")) return;
    await fetch(`/api/tables/${id}`, { method: "DELETE" });
    const list = await loadTables();
    if (active?.id === id) {
      if (list.length) loadTable(list[0].id);
      else {
        setActive(null);
        setRecords([]);
      }
    }
  }

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Airtable Lite
        </span>

        {active ? (
          <input
            data-testid="table-name"
            value={active.name}
            onChange={(e) => {
              const name = e.target.value;
              setActive((t) => (t ? { ...t, name } : t));
              setTables((ts) =>
                ts.map((t) => (t.id === active.id ? { ...t, name } : t))
              );
              fetch(`/api/tables/${active.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name }),
              });
            }}
            className="w-40 rounded border border-transparent px-1 py-0.5 text-xs text-slate-200 hover:border-line focus:border-[#4f9dff] focus:outline-none"
          />
        ) : null}

        <div className="relative ml-auto">
          <Search
            size={11}
            className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500"
          />
          <input
            data-testid="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search rows..."
            className="w-40 rounded border border-line bg-[#0e1219] py-1 pl-6 pr-2 text-xs text-slate-200 placeholder:text-slate-600"
          />
        </div>

        <span data-testid="row-count" className="text-[10px] text-slate-500">
          {filtered.length} row{filtered.length === 1 ? "" : "s"}
        </span>
      </header>

      {error ? (
        <div
          data-testid="error-banner"
          className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-3 py-1 text-xs text-red-300"
        >
          <AlertTriangle size={11} /> {error}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="w-44 shrink-0 border-r border-line bg-panel p-2">
          <button
            data-testid="new-table"
            onClick={() => setShowNewTable((v) => !v)}
            className="mb-2 flex w-full items-center justify-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-xs text-slate-300 hover:bg-[#27334a]"
          >
            <Plus size={12} /> New table
          </button>

          {showNewTable ? (
            <div className="mb-2 flex gap-1">
              <input
                autoFocus
                data-testid="new-table-input"
                value={newTableName}
                onChange={(e) => setNewTableName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") createTable();
                  if (e.key === "Escape") setShowNewTable(false);
                }}
                placeholder="Table name"
                className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-1.5 py-1 text-xs text-slate-200"
              />
              <button
                data-testid="new-table-submit"
                onClick={createTable}
                className="rounded bg-[#2563eb] px-1.5 text-xs text-white"
              >
                <Check size={11} />
              </button>
            </div>
          ) : null}

          <ul className="space-y-0.5">
            {tables.map((t) => (
              <li key={t.id} className="group flex items-center gap-1">
                <button
                  data-testid={`table-${t.id}`}
                  onClick={() => {
                    loadTable(t.id);
                    setQuery("");
                  }}
                  className={`flex-1 truncate rounded px-1.5 py-1 text-left text-xs ${
                    active?.id === t.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <Table2 size={10} className="mr-1 inline" />
                  {t.name}
                </button>
                <button
                  aria-label="Delete table"
                  className="hidden text-slate-600 group-hover:block hover:text-red-400"
                  onClick={() => deleteTable(t.id)}
                >
                  <Trash2 size={10} />
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <main className="min-w-0 flex-1 overflow-auto p-2">
          {!active ? (
            <p className="p-6 text-sm text-slate-500">
              No tables yet. Create one to start.
            </p>
          ) : (
            <>
              <table data-testid="grid" className="w-full border-collapse text-xs">
                <thead>
                  <tr>
                    <th className="w-8 border border-line bg-panel" />
                    {active.columns.map((c) => (
                      <th
                        key={c.id}
                        data-testid={`col-${c.id}`}
                        className="group border border-line bg-panel px-2 py-1 text-left font-normal"
                      >
                        <div className="flex items-center gap-1">
                          <span className="text-slate-500">
                            {TYPE_ICON[c.type]}
                          </span>
                          <span className="text-slate-300">{c.name}</span>
                          <button
                            aria-label={`Delete column ${c.name}`}
                            className="ml-auto hidden text-slate-600 group-hover:block hover:text-red-400"
                            onClick={() => dropColumn(c.id)}
                          >
                            <X size={9} />
                          </button>
                        </div>
                      </th>
                    ))}
                    <th className="w-8 border border-line bg-panel" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => (
                    <tr key={r.id} data-testid={`row-${r.id}`}>
                      <td className="border border-line bg-panel px-1 text-center text-[9px] text-slate-600">
                        {r.id}
                      </td>
                      {active.columns.map((c) => (
                        <td
                          key={c.id}
                          className={`border border-line p-0 ${
                            savedCell === `${r.id}:${c.id}` ? "bg-emerald-900/20" : ""
                          }`}
                        >
                          <Cell
                            column={c}
                            value={r.data[c.id]}
                            recordId={r.id}
                            onChange={(v) => editCell(r.id, c.id, v)}
                          />
                        </td>
                      ))}
                      <td className="border border-line bg-panel text-center">
                        <button
                          aria-label="Delete row"
                          data-testid={`delete-row-${r.id}`}
                          onClick={() => deleteRow(r.id)}
                          className="text-slate-600 hover:text-red-400"
                        >
                          <Trash2 size={10} />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filtered.length === 0 ? (
                    <tr>
                      <td
                        colSpan={active.columns.length + 2}
                        className="border border-line px-2 py-3 text-slate-600"
                      >
                        {query ? "No rows match that search." : "No rows yet."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>

              <div className="mt-2 flex items-center gap-2">
                <button
                  data-testid="add-row"
                  onClick={addRow}
                  className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-xs text-slate-300 hover:bg-[#27334a]"
                >
                  <Plus size={11} /> Add row
                </button>

                <div className="ml-4 flex items-center gap-1 text-[10px] text-slate-600">
                  add column:
                  {(["text", "number", "select", "checkbox", "date"] as ColumnType[]).map(
                    (t) => (
                      <button
                        key={t}
                        data-testid={`add-column-${t}`}
                        onClick={() => addColumn(t)}
                        className="rounded border border-line px-1.5 py-0.5 hover:border-slate-500 hover:text-slate-300"
                      >
                        {t}
                      </button>
                    )
                  )}
                </div>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}

function Cell({
  column,
  value,
  recordId,
  onChange,
}: {
  column: Column;
  value: unknown;
  recordId: number;
  onChange: (v: unknown) => void;
}) {
  const common =
    "w-full bg-transparent px-2 py-1 text-xs text-slate-200 focus:outline-none focus:bg-[#131822]";

  if (column.type === "checkbox") {
    return (
      <input
        type="checkbox"
        data-testid={`cell-${recordId}-${column.id}`}
        checked={value === true}
        onChange={(e) => onChange(e.target.checked)}
        className="mx-auto block accent-[#4f9dff]"
      />
    );
  }

  if (column.type === "select") {
    return (
      <select
        data-testid={`cell-${recordId}-${column.id}`}
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
        className={common}
      >
        <option value="">—</option>
        {(column.options ?? []).map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }

  if (column.type === "date") {
    return (
      <input
        type="date"
        data-testid={`cell-${recordId}-${column.id}`}
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
        className={common}
      />
    );
  }

  return (
    <input
      type={column.type === "number" ? "number" : "text"}
      data-testid={`cell-${recordId}-${column.id}`}
      value={String(value ?? "")}
      onChange={(e) => onChange(e.target.value)}
      className={common}
      placeholder={column.type === "number" ? "0" : ""}
    />
  );
}
