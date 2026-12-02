"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Heart,
  Coins,
  Sparkles,
  Plus,
  Trash2,
  TrendingUp,
  TrendingDown,
  Flame,
  AlertTriangle,
  Star,
} from "lucide-react";

interface Profile {
  name: string;
  xp: number;
  gold: number;
  hp: number;
  max_hp: number;
  level: number;
  intoLevel: number;
  needed: number;
  percent: number;
}

interface Habit {
  id: number;
  name: string;
  kind: "habit" | "daily" | "todo";
  difficulty: "trivial" | "easy" | "medium" | "hard";
  positive_only: number;
  counter_up: number;
  counter_down: number;
  total_up: number;
  last_up: string | null;
}

interface LogEntry {
  id: number;
  habit_id: number;
  habit_name: string;
  direction: string;
  xp: number;
  gold: number;
  hp: number;
  day: string;
  created_at: string;
}

const DIFF_STYLE: Record<string, string> = {
  trivial: "text-slate-500",
  easy: "text-sky-400",
  medium: "text-amber-400",
  hard: "text-red-400",
};

const KIND_LABEL: Record<string, string> = {
  habit: "habit",
  daily: "daily",
  todo: "to-do",
};

export default function Client() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [recent, setRecent] = useState<LogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [draft, setDraft] = useState({
    name: "",
    kind: "habit",
    difficulty: "easy",
    positive_only: false,
  });
  const [showDraft, setShowDraft] = useState(false);

  const offsetMinutes = useMemo(() => -new Date().getTimezoneOffset(), []);

  const load = useCallback(async () => {
    const r = await fetch("/api/habits", { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setProfile(data.profile);
    setHabits(data.habits ?? []);
    setRecent(data.recent ?? []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function createHabit() {
    setError(null);
    const r = await fetch("/api/habits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create the habit");
      return;
    }
    setDraft({ name: "", kind: "habit", difficulty: "easy", positive_only: false });
    setShowDraft(false);
    await load();
  }

  async function log(habit: Habit, direction: "up" | "down") {
    setError(null);
    setNotice(null);

    const r = await fetch("/api/log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        habit_id: habit.id,
        direction,
        offset_minutes: offsetMinutes,
      }),
    });

    const data = await r.json();

    if (!r.ok) {
      // "already checked in today" is not an error the user should be alarmed by,
      // it is information -- distinguish it from a real failure
      if (data.duplicate) {
        setNotice(
          direction === "up"
            ? `Already checked in for ${habit.name} today.`
            : `Already recorded a slip for ${habit.name} today.`
        );
      } else {
        setError(data.error ?? "could not log that");
      }
      await load();
      return;
    }

    if (data.leveledUp) {
      setNotice(`Level up! You are now level ${data.profile.level}.`);
    } else {
      setNotice(
        direction === "up"
          ? `+${data.awards.xp} XP, +${data.awards.gold} gold`
          : `${data.awards.hp} HP`,
      );
    }

    await load();
  }

  async function removeHabit(id: number) {
    if (!confirm("Delete this habit? The XP you earned stays.")) return;
    await fetch(`/api/habits?id=${id}`, { method: "DELETE" });
    await load();
  }

  const hpPercent = profile ? Math.round((profile.hp / profile.max_hp) * 100) : 0;

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Star size={13} className="text-amber-400" />
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Habitica Lite
        </span>

        {profile ? (
          <div className="ml-auto flex items-center gap-3 text-[11px]">
            <span data-testid="level" className="flex items-center gap-1 text-slate-200">
              <Sparkles size={11} className="text-violet-400" />
              Level {profile.level}
            </span>
            <span className="flex items-center gap-1 text-amber-400">
              <Coins size={11} />
              <span data-testid="gold">{profile.gold}</span>
            </span>
            <span className="flex items-center gap-1 text-red-400">
              <Heart size={11} />
              <span data-testid="hp">
                {profile.hp}/{profile.max_hp}
              </span>
            </span>
          </div>
        ) : null}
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

      {notice ? (
        <div
          data-testid="notice-banner"
          className="flex items-center gap-2 border-b border-line bg-[#141a24] px-3 py-1 text-xs text-sky-300"
        >
          <Sparkles size={11} /> {notice}
          <button className="ml-auto underline" onClick={() => setNotice(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <main className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-2xl">
          {profile ? (
            <section className="mb-4 rounded border border-line bg-panel p-3">
              <div className="mb-2 flex items-baseline gap-2">
                <span className="text-lg font-semibold text-white">
                  {profile.name}
                </span>
                <span className="text-[11px] text-slate-500">
                  {profile.xp} XP total
                </span>
                <span
                  data-testid="xp-progress-text"
                  className="ml-auto text-[10px] text-slate-500"
                >
                  {profile.intoLevel} / {profile.needed} to level {profile.level + 1}
                </span>
              </div>

              <div className="mb-1 h-2 rounded bg-[#1e2635]">
                <div
                  data-testid="xp-bar"
                  className="h-2 rounded bg-violet-500 transition-all"
                  style={{ width: `${profile.percent}%` }}
                />
              </div>

              <div className="mt-2 flex items-center gap-2">
                <Heart size={10} className="text-red-400" />
                <div className="h-1.5 flex-1 rounded bg-[#1e2635]">
                  <div
                    data-testid="hp-bar"
                    className={`h-1.5 rounded transition-all ${
                      hpPercent > 50
                        ? "bg-emerald-500"
                        : hpPercent > 20
                          ? "bg-amber-500"
                          : "bg-red-500"
                    }`}
                    style={{ width: `${hpPercent}%` }}
                  />
                </div>
                <span className="text-[10px] text-slate-600">{hpPercent}%</span>
              </div>
            </section>
          ) : null}

          <div className="mb-2 flex items-center gap-2">
            <h2 className="text-[10px] uppercase tracking-wider text-slate-500">
              Habits and dailies
            </h2>
            <button
              data-testid="new-habit-toggle"
              onClick={() => setShowDraft((v) => !v)}
              className="ml-auto flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[11px] text-white"
            >
              <Plus size={10} /> New
            </button>
          </div>

          {showDraft ? (
            <div className="mb-2 rounded border border-line bg-panel p-2">
              <div className="mb-1 flex flex-wrap gap-1">
                <input
                  data-testid="habit-name"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="Read 20 pages"
                  className="min-w-0 flex-1 rounded border border-line bg-[#0e1219] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
                />
                <select
                  data-testid="habit-kind"
                  value={draft.kind}
                  onChange={(e) => setDraft({ ...draft, kind: e.target.value })}
                  className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                >
                  <option value="habit">habit</option>
                  <option value="daily">daily</option>
                  <option value="todo">to-do</option>
                </select>
                <select
                  data-testid="habit-difficulty"
                  value={draft.difficulty}
                  onChange={(e) => setDraft({ ...draft, difficulty: e.target.value })}
                  className="rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-300"
                >
                  <option value="trivial">trivial</option>
                  <option value="easy">easy</option>
                  <option value="medium">medium</option>
                  <option value="hard">hard</option>
                </select>
              </div>
              <label className="mb-1 flex items-center gap-1 text-[10px] text-slate-400">
                <input
                  type="checkbox"
                  data-testid="habit-positive-only"
                  checked={draft.positive_only}
                  onChange={(e) =>
                    setDraft({ ...draft, positive_only: e.target.checked })
                  }
                  className="accent-[#4f9dff]"
                />
                positive only — cannot be marked as a slip
              </label>
              <button
                data-testid="create-habit"
                onClick={createHabit}
                className="rounded bg-[#2563eb] px-3 py-1 text-[11px] text-white"
              >
                Create
              </button>
            </div>
          ) : null}

          <ul data-testid="habit-list" className="mb-4 space-y-1">
            {habits.map((h) => (
              <li
                key={h.id}
                data-testid={`habit-${h.id}`}
                className="flex items-center gap-2 rounded border border-line bg-panel px-2 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm text-slate-100">{h.name}</span>
                    <span className="rounded bg-[#1e2635] px-1 text-[9px] text-slate-500">
                      {KIND_LABEL[h.kind]}
                    </span>
                    <span
                      className={`text-[9px] ${DIFF_STYLE[h.difficulty]}`}
                    >
                      {h.difficulty}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[9px] text-slate-600">
                    <span
                      data-testid={`count-up-${h.id}`}
                      className="flex items-center gap-0.5 text-emerald-600"
                    >
                      <TrendingUp size={8} />
                      {h.counter_up}
                    </span>
                    {!h.positive_only ? (
                      <span
                        data-testid={`count-down-${h.id}`}
                        className="flex items-center gap-0.5 text-red-600"
                      >
                        <TrendingDown size={8} />
                        {h.counter_down}
                      </span>
                    ) : null}
                    {h.last_up ? (
                      <span className="flex items-center gap-0.5">
                        <Flame size={8} /> {h.last_up}
                      </span>
                    ) : null}
                  </div>
                </div>

                <button
                  data-testid={`up-${h.id}`}
                  onClick={() => log(h, "up")}
                  className="rounded bg-emerald-700/70 px-2 py-0.5 text-[11px] text-emerald-100 hover:bg-emerald-600"
                >
                  +
                </button>
                {!h.positive_only ? (
                  <button
                    data-testid={`down-${h.id}`}
                    onClick={() => log(h, "down")}
                    className="rounded bg-red-900/60 px-2 py-0.5 text-[11px] text-red-200 hover:bg-red-800"
                  >
                    −
                  </button>
                ) : null}
                <button
                  aria-label="Delete habit"
                  data-testid={`delete-habit-${h.id}`}
                  onClick={() => removeHabit(h.id)}
                  className="text-slate-600 hover:text-red-400"
                >
                  <Trash2 size={10} />
                </button>
              </li>
            ))}
            {habits.length === 0 ? (
              <li className="py-8 text-center text-[11px] text-slate-600">
                Add a habit to start earning XP.
              </li>
            ) : null}
          </ul>

          <section className="rounded border border-line bg-panel p-2">
            <h3 className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
              Recent activity
            </h3>
            <ul data-testid="recent" className="space-y-0.5">
              {recent.length === 0 ? (
                <li className="text-[10px] text-slate-600">Nothing logged yet.</li>
              ) : null}
              {recent.slice(0, 12).map((e) => (
                <li
                  key={e.id}
                  className="flex items-center gap-2 text-[10px] text-slate-500"
                >
                  <span className="w-20 text-slate-600">{e.day}</span>
                  <span
                    className={
                      e.direction === "up" ? "text-emerald-500" : "text-red-500"
                    }
                  >
                    {e.direction === "up" ? "▲" : "▼"}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-slate-400">
                    {e.habit_name}
                  </span>
                  <span className="w-12 text-right text-violet-400">
                    {e.xp > 0 ? `+${e.xp} xp` : ""}
                  </span>
                  <span className="w-12 text-right text-red-400">
                    {e.hp < 0 ? `${e.hp} hp` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </main>
    </div>
  );
}
