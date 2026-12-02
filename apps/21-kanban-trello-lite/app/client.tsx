"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Plus,
  Trash2,
  X,
  LayoutGrid,
  AlertTriangle,
  Check,
  Tag,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";

interface BoardSummary {
  id: number;
  name: string;
  list_count: number;
  card_count: number;
}

interface List {
  id: number;
  name: string;
  position: number;
}

interface Card {
  id: number;
  list_id: number;
  title: string;
  description: string;
  position: number;
  done: number;
  labels: number[];
}

interface Label {
  id: number;
  name: string;
  color: string;
}

export default function Client() {
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [activeBoard, setActiveBoard] = useState<number | null>(null);
  const [boardName, setBoardName] = useState("");
  const [lists, setLists] = useState<List[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [labels, setLabels] = useState<Label[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Card | null>(null);

  const [newBoardName, setNewBoardName] = useState("");
  const [showNewBoard, setShowNewBoard] = useState(false);

  /** Which card is being dragged. A ref would not re-render, and the drop targets
   *  need to know so they can highlight. */
  const [dragging, setDragging] = useState<number | null>(null);

  const loadBoards = useCallback(async () => {
    const r = await fetch("/api/boards", { cache: "no-store" });
    if (!r.ok) return [];
    const data = await r.json();
    setBoards(data.boards ?? []);
    return data.boards as BoardSummary[];
  }, []);

  const loadBoard = useCallback(async (id: number) => {
    const r = await fetch(`/api/boards?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setBoardName(data.board.name);
    setLists(data.lists ?? []);
    setCards(data.cards ?? []);
    setLabels(data.labels ?? []);
  }, []);

  /**
   * The selected board is kept in the URL, because React state does not survive a
   * reload and "refresh the page and you are back on the first board" is a real
   * annoyance rather than a test artefact. It also makes a board linkable.
   */
  const setBoardInUrl = useCallback((id: number) => {
    const url = new URL(window.location.href);
    url.searchParams.set("board", String(id));
    window.history.replaceState(null, "", url.toString());
  }, []);

  useEffect(() => {
    loadBoards().then((list) => {
      if (!list.length) return;

      const fromUrl = new URL(window.location.href).searchParams.get("board");
      const parsed = fromUrl === null ? NaN : Number(fromUrl);
      if (Number.isInteger(parsed) && list.some((b) => b.id === parsed)) {
        setActiveBoard(parsed);
        return;
      }

      if (activeBoard === null) setActiveBoard(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadBoards]);

  useEffect(() => {
    if (activeBoard !== null) {
      loadBoard(activeBoard);
      setBoardInUrl(activeBoard);
    }
  }, [activeBoard, loadBoard, setBoardInUrl]);

  async function createBoard() {
    if (!newBoardName.trim()) return;
    setError(null);
    const r = await fetch("/api/boards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newBoardName.trim() }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the board");
      return;
    }
    setNewBoardName("");
    setShowNewBoard(false);
    await loadBoards();
    setActiveBoard(data.board.id);
  }

  async function addCard(listId: number, title: string) {
    if (!title.trim()) return;
    setError(null);
    const r = await fetch("/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ list_id: listId, title: title.trim() }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not add the card");
      return;
    }
    await loadBoard(activeBoard!);
    await loadBoards();
  }

  async function addList(name: string) {
    if (!name.trim()) return;
    const r = await fetch("/api/lists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ board_id: activeBoard, name: name.trim() }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not add the list");
      return;
    }
    await loadBoard(activeBoard!);
  }

  /**
   * Drop a card into a list at a given index.
   *
   * The UI optimistically reorders, then adopts the server's order -- because the
   * server renumbers to contiguous integers and the client cannot know the result of
   * a move that crosses lists without asking.
   */
  async function dropCard(cardId: number, toListId: number, toIndex: number) {
    setError(null);
    setDragging(null);

    const r = await fetch("/api/cards/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        card_id: cardId,
        to_list_id: toListId,
        to_index: toIndex,
      }),
    });

    if (!r.ok) {
      setError((await r.json()).error ?? "could not move the card");
      await loadBoard(activeBoard!);
      return;
    }

    await loadBoard(activeBoard!);
  }

  async function updateCard(id: number, patch: Record<string, unknown>) {
    const r = await fetch("/api/cards", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, ...patch }),
    });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not update the card");
      return;
    }
    await loadBoard(activeBoard!);
    if (selected?.id === id) {
      const data = await r.json();
      setSelected((s) => (s ? { ...s, ...data.card } : s));
    }
  }

  async function deleteCard(id: number) {
    if (!confirm("Delete this card?")) return;
    await fetch(`/api/cards?id=${id}`, { method: "DELETE" });
    if (selected?.id === id) setSelected(null);
    await loadBoard(activeBoard!);
    await loadBoards();
  }

  async function deleteList(id: number) {
    if (!confirm("Delete this list and every card in it?")) return;
    const r = await fetch(`/api/lists?id=${id}`, { method: "DELETE" });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not delete the list");
      return;
    }
    await loadBoard(activeBoard!);
  }

  async function moveList(id: number, direction: -1 | 1) {
    const index = lists.findIndex((l) => l.id === id);
    if (index < 0) return;
    const target = index + direction;
    if (target < 0 || target >= lists.length) return;

    await fetch("/api/lists", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, to_index: target }),
    });
    await loadBoard(activeBoard!);
  }

  const cardsByList = useMemo(() => {
    const map = new Map<number, Card[]>();
    for (const list of lists) map.set(list.id, []);
    for (const card of cards) {
      const bucket = map.get(card.list_id);
      if (bucket) bucket.push(card);
    }
    for (const bucket of map.values()) {
      bucket.sort((a, b) => a.position - b.position || a.id - b.id);
    }
    return map;
  }, [lists, cards]);

  const labelById = useMemo(() => {
    const map = new Map<number, Label>();
    for (const l of labels) map.set(l.id, l);
    return map;
  }, [labels]);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <LayoutGrid size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Trello Lite
        </span>

        <select
          data-testid="board-select"
          value={activeBoard ?? ""}
          onChange={(e) => {
            setActiveBoard(Number(e.target.value));
            setSelected(null);
          }}
          className="ml-2 rounded border border-line bg-[#0e1219] px-1.5 py-0.5 text-[11px] text-slate-300"
        >
          {boards.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>

        <span data-testid="card-count" className="ml-auto text-[10px] text-slate-500">
          {cards.length} card{cards.length === 1 ? "" : "s"}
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
        <main className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden p-3">
          {activeBoard === null ? (
            <div className="mx-auto mt-16 max-w-xs text-center text-slate-600">
              <LayoutGrid size={28} className="mx-auto mb-2 opacity-40" />
              <p className="mb-3 text-xs">Create a board to get started.</p>
            </div>
          ) : (
            <div data-testid="board" className="flex h-full items-start gap-2">
              {lists.map((list, index) => {
                const listCards = cardsByList.get(list.id) ?? [];
                return (
                  <div
                    key={list.id}
                    data-testid={`list-${list.id}`}
                    className="flex max-h-full w-56 shrink-0 flex-col rounded border border-line bg-panel"
                    onDragOver={(e) => {
                      // preventDefault is what makes this a valid drop target
                      e.preventDefault();
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const cardId = Number(
                        e.dataTransfer.getData("text/card-id") || dragging
                      );
                      if (Number.isInteger(cardId)) {
                        // dropping on the list background appends
                        dropCard(cardId, list.id, listCards.length);
                      }
                    }}
                  >
                    <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1">
                      <span
                        data-testid={`list-name-${list.id}`}
                        className="min-w-0 flex-1 truncate text-[11px] font-medium text-slate-200"
                      >
                        {list.name}
                      </span>
                      <span className="text-[9px] text-slate-600">
                        {listCards.length}
                      </span>
                      <button
                        aria-label="Move list left"
                        data-testid={`list-left-${list.id}`}
                        onClick={() => moveList(list.id, -1)}
                        disabled={index === 0}
                        className="text-slate-600 hover:text-slate-300 disabled:opacity-30"
                      >
                        <ChevronLeft size={9} />
                      </button>
                      <button
                        aria-label="Move list right"
                        data-testid={`list-right-${list.id}`}
                        onClick={() => moveList(list.id, 1)}
                        disabled={index === lists.length - 1}
                        className="text-slate-600 hover:text-slate-300 disabled:opacity-30"
                      >
                        <ChevronRight size={9} />
                      </button>
                      <button
                        aria-label="Delete list"
                        data-testid={`delete-list-${list.id}`}
                        onClick={() => deleteList(list.id)}
                        className="text-slate-600 hover:text-red-400"
                      >
                        <Trash2 size={9} />
                      </button>
                    </div>

                    <ul
                      data-testid={`cards-${list.id}`}
                      className="min-h-0 flex-1 space-y-1 overflow-y-auto p-1"
                    >
                      {listCards.map((card, cardIndex) => (
                        <li
                          key={card.id}
                          data-testid={`card-${card.id}`}
                          draggable
                          onDragStart={(e) => {
                            setDragging(card.id);
                            e.dataTransfer.setData("text/card-id", String(card.id));
                            e.dataTransfer.effectAllowed = "move";
                          }}
                          onDragEnd={() => setDragging(null)}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const cardId = Number(
                              e.dataTransfer.getData("text/card-id") || dragging
                            );
                            if (Number.isInteger(cardId) && cardId !== card.id) {
                              // dropping ON a card inserts before it
                              dropCard(cardId, list.id, cardIndex);
                            }
                          }}
                          className={`cursor-grab rounded border bg-[#0f131a] px-2 py-1 ${
                            dragging === card.id
                              ? "border-[#4f9dff] opacity-50"
                              : "border-line"
                          }`}
                        >
                          <div className="mb-0.5 flex flex-wrap gap-0.5">
                            {card.labels.map((labelId) => {
                              const label = labelById.get(labelId);
                              if (!label) return null;
                              return (
                                <span
                                  key={labelId}
                                  title={label.name}
                                  className="h-1.5 w-6 rounded-sm"
                                  style={{ background: label.color }}
                                />
                              );
                            })}
                          </div>
                          <button
                            data-testid={`open-card-${card.id}`}
                            onClick={() => setSelected(card)}
                            className="block w-full text-left text-[11px] leading-4 text-slate-200"
                          >
                            {card.title}
                          </button>
                        </li>
                      ))}
                    </ul>

                    <div className="shrink-0 border-t border-line p-1">
                      <input
                        data-testid={`add-card-${list.id}`}
                        placeholder="+ add a card"
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            addCard(list.id, e.currentTarget.value);
                            e.currentTarget.value = "";
                          }
                        }}
                        className="w-full rounded bg-transparent px-1 py-0.5 text-[10px] text-slate-300 placeholder:text-slate-600 focus:bg-[#0e1219] focus:outline-none"
                      />
                    </div>
                  </div>
                );
              })}

              <div className="w-40 shrink-0">
                <input
                  data-testid="add-list"
                  placeholder="+ add a list"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      addList(e.currentTarget.value);
                      e.currentTarget.value = "";
                    }
                  }}
                  className="w-full rounded border border-dashed border-line bg-transparent px-2 py-1 text-[10px] text-slate-400 placeholder:text-slate-600 focus:border-slate-500 focus:outline-none"
                />
              </div>
            </div>
          )}
        </main>

        {selected ? (
          <aside
            data-testid="card-panel"
            className="flex w-64 shrink-0 flex-col border-l border-line bg-panel p-2"
          >
            <div className="mb-1 flex items-center gap-1">
              <h3 className="text-[10px] uppercase tracking-wider text-slate-500">
                Card
              </h3>
              <button
                data-testid="close-card"
                onClick={() => setSelected(null)}
                className="ml-auto text-slate-600 hover:text-slate-300"
              >
                <X size={11} />
              </button>
            </div>

            <textarea
              data-testid="card-title"
              value={selected.title}
              onChange={(e) => setSelected({ ...selected, title: e.target.value })}
              onBlur={(e) => {
                // save on blur with the CURRENT value, not a closure copy: saving the
                // stale value on blur is how a rename silently reverts
                const next = e.target.value.trim();
                if (next && next !== selected.title) return;
                if (next) updateCard(selected.id, { title: next });
              }}
              rows={2}
              className="mb-1 w-full resize-none rounded border border-line bg-[#0e1219] px-2 py-1 text-[12px] text-slate-100"
            />

            <textarea
              data-testid="card-description"
              value={selected.description}
              onChange={(e) =>
                setSelected({ ...selected, description: e.target.value })
              }
              onBlur={(e) => updateCard(selected.id, { description: e.target.value })}
              placeholder="Description"
              rows={4}
              className="mb-2 w-full resize-none rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-300 placeholder:text-slate-600"
            />

            <h4 className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-500">
              <Tag size={8} /> Labels
            </h4>
            <div className="mb-2 flex flex-wrap gap-1">
              {labels.map((label) => {
                const on = selected.labels.includes(label.id);
                return (
                  <button
                    key={label.id}
                    data-testid={`label-${label.id}`}
                    onClick={() =>
                      updateCard(selected.id, {
                        label_ids: on
                          ? selected.labels.filter((x) => x !== label.id)
                          : [...selected.labels, label.id],
                      })
                    }
                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                      on ? "text-white" : "text-slate-400"
                    }`}
                    style={{
                      background: on ? label.color : "#1e2635",
                    }}
                  >
                    {label.name}
                  </button>
                );
              })}
            </div>

            <div className="mt-auto flex gap-1">
              <button
                data-testid="toggle-done"
                onClick={() => updateCard(selected.id, { done: !selected.done })}
                className={`flex items-center gap-1 rounded px-2 py-1 text-[10px] ${
                  selected.done
                    ? "bg-emerald-700 text-white"
                    : "bg-[#1e2635] text-slate-300"
                }`}
              >
                <Check size={9} /> {selected.done ? "done" : "mark done"}
              </button>
              <button
                data-testid="delete-card"
                onClick={() => deleteCard(selected.id)}
                className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
              >
                <Trash2 size={9} /> delete
              </button>
            </div>
          </aside>
        ) : null}

        <aside className="flex w-36 shrink-0 flex-col border-l border-line bg-panel p-2">
          <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
            Boards
          </h3>
          <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {boards.map((b) => (
              <li key={b.id}>
                <button
                  data-testid={`board-${b.id}`}
                  onClick={() => {
                    setActiveBoard(b.id);
                    setSelected(null);
                  }}
                  className={`w-full rounded px-1.5 py-1 text-left text-[11px] ${
                    activeBoard === b.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <span className="block truncate">{b.name}</span>
                  <span className="text-[9px] text-slate-600">
                    {b.card_count} cards
                  </span>
                </button>
              </li>
            ))}
          </ul>

          {showNewBoard ? (
            <div className="mt-2 shrink-0 space-y-1">
              <input
                data-testid="new-board-name"
                value={newBoardName}
                onChange={(e) => setNewBoardName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") createBoard();
                }}
                placeholder="name"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200"
              />
              <button
                data-testid="create-board"
                onClick={createBoard}
                className="w-full rounded bg-[#2563eb] px-2 py-1 text-[10px] text-white"
              >
                Create
              </button>
            </div>
          ) : (
            <button
              data-testid="new-board-toggle"
              onClick={() => setShowNewBoard(true)}
              className="mt-2 flex shrink-0 items-center justify-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
            >
              <Plus size={9} /> New board
            </button>
          )}
        </aside>
      </div>
    </div>
  );
}
