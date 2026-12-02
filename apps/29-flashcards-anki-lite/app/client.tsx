"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Layers,
  Plus,
  Trash2,
  AlertTriangle,
  RotateCcw,
  Eye,
  Check,
  Brain,
  CalendarClock,
  Upload,
} from "lucide-react";

interface DeckSummary {
  id: number;
  name: string;
  description: string;
  card_count: number;
}

interface CardRow {
  id: number;
  front: string;
  back: string;
  ease: number;
  interval_days: number;
  repetitions: number;
  due_at: string;
  lapses: number;
  due: boolean;
}

interface DeckStats {
  total: number;
  due: number;
  new_cards: number;
  learning: number;
  mature: number;
  average_ease: number;
}

interface DeckDetail {
  deck: { id: number; name: string; description: string };
  cards: CardRow[];
  queue: number[];
  stats: DeckStats;
}

interface Preview {
  grade: number;
  interval_days: number;
  ease: number;
  lapsed: boolean;
}

const GRADE_LABELS: Record<number, string> = {
  0: "Again",
  3: "Hard",
  4: "Good",
  5: "Easy",
};

const GRADE_CLASS: Record<number, string> = {
  0: "bg-red-900/60 text-red-200",
  3: "bg-amber-900/60 text-amber-200",
  4: "bg-blue-900/60 text-blue-200",
  5: "bg-emerald-900/60 text-emerald-200",
};

function humanInterval(days: number): string {
  const n = Math.max(0, Math.trunc(days));
  if (n === 0) return "today";
  if (n === 1) return "1 day";
  if (n < 30) return `${n} days`;
  if (n < 365) {
    const months = Math.round(n / 30);
    return `${months} mo`;
  }
  return `${Math.round((n / 365) * 10) / 10} yr`;
}

export default function Client() {
  const [decks, setDecks] = useState<DeckSummary[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [detail, setDetail] = useState<DeckDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showNewDeck, setShowNewDeck] = useState(false);
  const [newDeck, setNewDeck] = useState({ name: "", description: "" });

  const [showNewCard, setShowNewCard] = useState(false);
  const [newCard, setNewCard] = useState({ front: "", back: "" });

  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");

  const [studying, setStudying] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [queueIndex, setQueueIndex] = useState(0);
  const [previews, setPreviews] = useState<Preview[]>([]);
  const [lastOutcome, setLastOutcome] = useState<string | null>(null);

  const loadDecks = useCallback(async () => {
    const r = await fetch("/api/decks", { cache: "no-store" });
    if (!r.ok) return [];
    const d = await r.json();
    setDecks(d.decks ?? []);
    return d.decks as DeckSummary[];
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    const r = await fetch(`/api/decks?id=${id}`, { cache: "no-store" });
    if (!r.ok) return;
    setDetail(await r.json());
  }, []);

  useEffect(() => {
    loadDecks().then((list) => {
      if (!list.length) return;
      const fromUrl = new URL(window.location.href).searchParams.get("deck");
      const parsed = fromUrl === null ? NaN : Number(fromUrl);
      const match = list.find((d) => d.id === parsed);
      setActiveId(match ? match.id : list[0].id);
    });
  }, [loadDecks]);

  useEffect(() => {
    if (activeId === null) return;
    loadDetail(activeId);
    const url = new URL(window.location.href);
    url.searchParams.set("deck", String(activeId));
    window.history.replaceState(null, "", url.toString());
  }, [activeId, loadDetail]);

  const currentCard: CardRow | null =
    studying && detail && detail.queue.length > 0
      ? detail.cards.find((c) => c.id === detail.queue[queueIndex]) ?? null
      : null;

  const loadPreviews = useCallback(async (cardId: number) => {
    const r = await fetch(`/api/review?card_id=${cardId}`, { cache: "no-store" });
    if (!r.ok) return;
    const d = await r.json();
    setPreviews(d.previews ?? []);
  }, []);

  useEffect(() => {
    if (currentCard) {
      setRevealed(false);
      loadPreviews(currentCard.id);
    }
  }, [currentCard?.id, loadPreviews, currentCard]);

  async function createDeck() {
    setError(null);
    const r = await fetch("/api/decks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "deck", ...newDeck }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not create the deck");
      return;
    }
    setNewDeck({ name: "", description: "" });
    setShowNewDeck(false);
    await loadDecks();
    setActiveId(d.deck.id);
  }

  async function createCard() {
    if (activeId === null) return;
    setError(null);
    const r = await fetch("/api/decks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "card", deck_id: activeId, ...newCard }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not add the card");
      return;
    }
    setNewCard({ front: "", back: "" });
    setShowNewCard(false);
    await loadDetail(activeId);
    await loadDecks();
  }

  async function importCards() {
    if (activeId === null) return;
    setError(null);

    // One card per line, front and back separated by a tab or a " | ".
    const rows = importText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.includes("\t") ? line.split("\t") : line.split(" | ");
        return { front: (parts[0] ?? "").trim(), back: (parts[1] ?? "").trim() };
      })
      .filter((row) => row.front);

    if (rows.length === 0) {
      setError("no usable lines: put the front and back on one line, separated by a tab or ' | '");
      return;
    }

    const r = await fetch("/api/decks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "import", deck_id: activeId, cards: rows }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not import");
      return;
    }

    setImportText("");
    setShowImport(false);
    await loadDetail(activeId);
    await loadDecks();
  }

  async function grade(g: number) {
    if (!currentCard || !detail) return;

    const r = await fetch("/api/review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ card_id: currentCard.id, grade: g }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d.error ?? "could not record the review");
      return;
    }

    setLastOutcome(
      `${GRADE_LABELS[g]} → next in ${humanInterval(d.outcome.interval_days)}`
    );

    // advance through the queue; when it runs out, the session is over
    if (queueIndex + 1 >= detail.queue.length) {
      setStudying(false);
      setQueueIndex(0);
      await loadDetail(activeId!);
    } else {
      setQueueIndex(queueIndex + 1);
    }
  }

  async function deleteItem(kind: "card" | "deck", id: number) {
    if (!confirm(`Delete this ${kind}?`)) return;
    await fetch(`/api/decks?kind=${kind}&id=${id}`, { method: "DELETE" });
    if (kind === "deck") {
      const list = await loadDecks();
      setActiveId(list.length ? list[0].id : null);
      if (!list.length) setDetail(null);
    } else if (activeId !== null) {
      await loadDetail(activeId);
      await loadDecks();
    }
  }

  function startStudying() {
    if (!detail || detail.queue.length === 0) return;
    setQueueIndex(0);
    setLastOutcome(null);
    setStudying(true);
  }

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Layers size={13} className="text-slate-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Flashcards Lite
        </span>

        {detail ? (
          <span className="ml-2 text-[11px] text-slate-400">{detail.deck.name}</span>
        ) : null}

        {detail ? (
          <span
            data-testid="stats"
            className="ml-auto flex items-center gap-2 text-[10px] text-slate-500"
          >
            <span data-testid="due-count">{detail.stats.due} due</span>
            <span>· {detail.stats.new_cards} new</span>
            <span>· {detail.stats.learning} learning</span>
            <span>· {detail.stats.mature} mature</span>
            <span data-testid="avg-ease">
              · ease {(detail.stats.average_ease / 100).toFixed(2)}
            </span>
          </span>
        ) : null}

        {detail && !studying ? (
          <button
            data-testid="start-study"
            onClick={startStudying}
            disabled={detail.queue.length === 0}
            className="flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[10px] text-white disabled:opacity-40"
          >
            <Brain size={9} /> Study {detail.queue.length ? `(${detail.queue.length})` : ""}
          </button>
        ) : null}
      </header>

      {error ? (
        <div
          data-testid="error-banner"
          className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-3 py-1 text-xs text-red-300"
        >
          <AlertTriangle size={11} />
          <span data-testid="error-text">{error}</span>
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-44 shrink-0 flex-col border-r border-line bg-panel p-2">
          <h3 className="mb-1 shrink-0 text-[10px] uppercase tracking-wider text-slate-500">
            Decks
          </h3>
          <ul
            data-testid="deck-list"
            className="mb-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto"
          >
            {decks.map((deck) => (
              <li key={deck.id} className="group flex items-center gap-0.5">
                <button
                  data-testid={`deck-${deck.id}`}
                  onClick={() => {
                    setStudying(false);
                    setActiveId(deck.id);
                  }}
                  className={`min-w-0 flex-1 rounded px-1.5 py-1 text-left text-[11px] ${
                    activeId === deck.id
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <span className="block truncate">{deck.name}</span>
                  <span className="text-[9px] text-slate-600">
                    {deck.card_count} cards
                  </span>
                </button>
                <button
                  aria-label="Delete deck"
                  data-testid={`delete-deck-${deck.id}`}
                  onClick={() => deleteItem("deck", deck.id)}
                  className="hidden shrink-0 text-slate-600 group-hover:block hover:text-red-400"
                >
                  <Trash2 size={8} />
                </button>
              </li>
            ))}
            {decks.length === 0 ? (
              <li className="py-4 text-center text-[10px] text-slate-600">None yet.</li>
            ) : null}
          </ul>

          {showNewDeck ? (
            <div className="mb-2 shrink-0 space-y-1">
              <input
                data-testid="new-deck-name"
                value={newDeck.name}
                onChange={(e) => setNewDeck({ ...newDeck, name: e.target.value })}
                placeholder="Spanish verbs"
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-600"
              />
              <button
                data-testid="create-deck"
                onClick={createDeck}
                className="w-full rounded bg-[#2563eb] px-2 py-1 text-[10px] text-white"
              >
                Create
              </button>
            </div>
          ) : (
            <button
              data-testid="new-deck-toggle"
              onClick={() => setShowNewDeck(true)}
              className="shrink-0 rounded bg-[#1e2635] px-2 py-1 text-[10px] text-slate-300"
            >
              + New deck
            </button>
          )}
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          {!detail ? (
            <div className="mt-16 text-center text-slate-600">
              <Layers size={28} className="mx-auto mb-2 opacity-40" />
              <p className="text-xs">Create a deck to get started.</p>
            </div>
          ) : studying && currentCard ? (
            <div className="mx-auto max-w-2xl">
              <div className="mb-2 flex items-center gap-2 text-[10px] text-slate-500">
                <span data-testid="queue-position">
                  {queueIndex + 1} / {detail.queue.length}
                </span>
                <button
                  data-testid="end-session"
                  onClick={() => {
                    setStudying(false);
                    setQueueIndex(0);
                  }}
                  className="ml-auto underline"
                >
                  end session
                </button>
              </div>

              <div
                data-testid="card-front"
                className="mb-2 rounded border border-line bg-panel p-6 text-center text-[15px] leading-6 text-slate-100"
              >
                {currentCard.front}
              </div>

              {revealed ? (
                <div
                  data-testid="card-back"
                  className="mb-3 rounded border border-blue-900/50 bg-blue-950/30 p-6 text-center text-[15px] leading-6 text-blue-100"
                >
                  {currentCard.back || <span className="text-slate-600">no back</span>}
                </div>
              ) : (
                <button
                  data-testid="reveal"
                  onClick={() => setRevealed(true)}
                  className="mb-3 flex w-full items-center justify-center gap-1 rounded bg-[#1e2635] py-2 text-[12px] text-slate-300"
                >
                  <Eye size={11} /> Show answer
                </button>
              )}

              {revealed ? (
                <div data-testid="grade-buttons" className="grid grid-cols-4 gap-2">
                  {[0, 3, 4, 5].map((g) => {
                    const preview = previews.find((p) => p.grade === g);
                    return (
                      <button
                        key={g}
                        data-testid={`grade-${g}`}
                        onClick={() => grade(g)}
                        className={`rounded px-2 py-2 text-[11px] ${GRADE_CLASS[g]}`}
                      >
                        <span className="block font-medium">{GRADE_LABELS[g]}</span>
                        <span className="block text-[9px] opacity-70">
                          {preview ? humanInterval(preview.interval_days) : "—"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {lastOutcome ? (
                <p data-testid="last-outcome" className="mt-2 text-center text-[10px] text-slate-500">
                  {lastOutcome}
                </p>
              ) : null}

              <p className="mt-3 text-center text-[9px] leading-3 text-slate-700">
                Ease {(currentCard.ease / 100).toFixed(2)} · interval{" "}
                {humanInterval(currentCard.interval_days)} · {currentCard.repetitions}{" "}
                successful reviews · {currentCard.lapses} lapses
              </p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl">
              <div className="mb-2 flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">{detail.deck.name}</h2>
                {detail.stats.due === 0 ? (
                  <span
                    data-testid="nothing-due"
                    className="flex items-center gap-1 rounded bg-emerald-950 px-1.5 py-0.5 text-[9px] text-emerald-400"
                  >
                    <Check size={8} /> nothing due
                  </span>
                ) : null}
                <button
                  data-testid="add-card-toggle"
                  onClick={() => setShowNewCard((v) => !v)}
                  className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
                >
                  <Plus size={10} /> Card
                </button>
                <button
                  data-testid="import-toggle"
                  onClick={() => setShowImport((v) => !v)}
                  className="flex items-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[11px] text-slate-300"
                >
                  <Upload size={10} /> Import
                </button>
              </div>

              {showNewCard ? (
                <div className="mb-2 rounded border border-line bg-panel p-2">
                  <input
                    data-testid="card-front-input"
                    value={newCard.front}
                    onChange={(e) => setNewCard({ ...newCard, front: e.target.value })}
                    placeholder="Front — the question"
                    className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                  />
                  <input
                    data-testid="card-back-input"
                    value={newCard.back}
                    onChange={(e) => setNewCard({ ...newCard, back: e.target.value })}
                    placeholder="Back — the answer"
                    className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                  />
                  <button
                    data-testid="save-card"
                    onClick={createCard}
                    className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
                  >
                    Add card
                  </button>
                </div>
              ) : null}

              {showImport ? (
                <div className="mb-2 rounded border border-line bg-panel p-2">
                  <p className="mb-1 text-[9px] text-slate-600">
                    One card per line, front and back separated by a tab or &quot; | &quot;.
                  </p>
                  <textarea
                    data-testid="import-text"
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    rows={5}
                    placeholder={"hola | hello\nadios | goodbye"}
                    className="mb-1 w-full resize-y rounded border border-line bg-[#0e1219] px-2 py-1 font-mono text-[10px] text-slate-300 placeholder:text-slate-600"
                  />
                  <button
                    data-testid="import-submit"
                    onClick={importCards}
                    className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
                  >
                    Import
                  </button>
                </div>
              ) : null}

              <ul data-testid="card-list" className="space-y-1">
                {detail.cards.map((card) => (
                  <li
                    key={card.id}
                    data-testid={`card-${card.id}`}
                    className="group flex items-center gap-2 rounded border border-line bg-panel px-2 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] text-slate-100">
                        {card.front}
                      </div>
                      <div className="truncate text-[10px] text-slate-600">
                        {card.back}
                      </div>
                    </div>
                    <span
                      data-testid={`due-${card.id}`}
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] ${
                        card.due
                          ? "bg-amber-950 text-amber-400"
                          : "bg-[#1e2635] text-slate-500"
                      }`}
                    >
                      {card.due ? "due" : humanInterval(card.interval_days)}
                    </span>
                    <span className="shrink-0 text-[9px] tabular-nums text-slate-600">
                      {(card.ease / 100).toFixed(2)}
                    </span>
                    <button
                      aria-label="Delete card"
                      data-testid={`delete-card-${card.id}`}
                      onClick={() => deleteItem("card", card.id)}
                      className="text-slate-600 hover:text-red-400"
                    >
                      <Trash2 size={9} />
                    </button>
                  </li>
                ))}
                {detail.cards.length === 0 ? (
                  <li className="py-6 text-center text-[11px] text-slate-600">
                    No cards yet.
                  </li>
                ) : null}
              </ul>

              <div className="mt-3 flex items-center gap-1 rounded border border-line bg-panel px-2 py-1.5 text-[9px] text-slate-600">
                <CalendarClock size={8} />
                SM-2 with integer-percent ease. A failing grade resets the interval to one
                day; ease never drops below 1.30.
                <span className="ml-auto flex items-center gap-1">
                  <RotateCcw size={8} /> {detail.stats.total} cards
                </span>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
