"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Calendar,
  Clock,
  Plus,
  Trash2,
  Check,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
} from "lucide-react";

interface EventType {
  id: number;
  slug: string;
  title: string;
  description: string;
  duration_min: number;
  buffer_min: number;
  booking_count: number;
}

interface Window_ {
  id?: number;
  weekday: number;
  start_min: number;
  end_min: number;
}

interface Slot {
  start: string;
  end: string;
}

interface Day {
  day: string;
  slots: Slot[];
}

interface Booking {
  id: number;
  starts_at: string;
  ends_at: string;
  name: string;
  email: string;
  notes: string;
  event_title: string;
  event_slug: string;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function minToLabel(m: number): string {
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function labelToMin(s: string): number {
  const [h, m] = s.split(":").map(Number);
  return h * 60 + (m || 0);
}

export default function Client() {
  const [eventTypes, setEventTypes] = useState<EventType[]>([]);
  const [availability, setAvailability] = useState<Window_[]>([]);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [days, setDays] = useState<Day[]>([]);
  const [openDay, setOpenDay] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [tab, setTab] = useState<"book" | "availability" | "bookings">("book");

  const [form, setForm] = useState({ name: "", email: "", notes: "" });
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Booking | null>(null);
  const [saving, setSaving] = useState(false);

  const [newType, setNewType] = useState({ slug: "", title: "", duration_min: 30, buffer_min: 0 });

  const loadSetup = useCallback(async () => {
    const r = await fetch("/api/event-types", { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setEventTypes(data.eventTypes ?? []);
    setAvailability(data.availability ?? []);
    if (!activeSlug && data.eventTypes?.length) {
      setActiveSlug(data.eventTypes[0].slug);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadSlots = useCallback(async (slug: string) => {
    const r = await fetch(`/api/event-types/${slug}/slots?days=14`, {
      cache: "no-store",
    });
    if (!r.ok) return;
    const data = await r.json();
    const nextDays = (data.days ?? []) as Day[];
    setDays(nextDays);

    // Keep the expanded day only if it still exists in the new data.
    //
    // The earlier version did `setOpenDay(d => d ?? first)`, which looks harmless
    // and is wrong: when you switch event types, an in-flight load for the
    // previous slug can resolve first and leave openDay pointing at a date that
    // the new response does not contain. The day header still renders, but no day
    // matches openDay, so no slots expand -- the calendar looks empty while the
    // header cheerfully reports "396 slots available".
    setOpenDay((current) =>
      current && nextDays.some((d) => d.day === current)
        ? current
        : (nextDays[0]?.day ?? null)
    );
  }, []);

  const loadBookings = useCallback(async () => {
    const r = await fetch("/api/bookings", { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    setBookings(data.bookings ?? []);
  }, []);

  useEffect(() => {
    loadSetup();
    loadBookings();
  }, [loadSetup, loadBookings]);

  useEffect(() => {
    if (activeSlug) loadSlots(activeSlug);
  }, [activeSlug, loadSlots]);

  async function createEventType() {
    setError(null);
    const r = await fetch("/api/event-types", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(newType),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not create event type");
      return;
    }
    setNewType({ slug: "", title: "", duration_min: 30, buffer_min: 0 });
    await loadSetup();
    setActiveSlug(data.eventType.slug);
  }

  async function addWindow(weekday: number) {
    const next: Window_[] = [
      ...availability,
      { weekday, start_min: 9 * 60, end_min: 17 * 60 },
    ];
    await saveAvailability(next);
  }

  async function saveAvailability(next: Window_[]) {
    setError(null);
    const r = await fetch("/api/availability", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        availability: next.map((w) => ({
          weekday: w.weekday,
          start_min: w.start_min,
          end_min: w.end_min,
        })),
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      setError(data.error ?? "could not save availability");
      return;
    }
    setAvailability(data.availability);
    if (activeSlug) await loadSlots(activeSlug);
  }

  async function book() {
    if (!selectedSlot || !activeSlug) return;
    setSaving(true);
    setError(null);
    try {
      const r = await fetch("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: activeSlug,
          start: selectedSlot.start,
          ...form,
        }),
      });
      const data = await r.json();
      if (!r.ok) {
        setError(data.error ?? "could not book");
        // a conflict means the slot list is stale: refresh it
        if (r.status === 409) await loadSlots(activeSlug);
        return;
      }
      setConfirmation(data.booking);
      setSelectedSlot(null);
      setForm({ name: "", email: "", notes: "" });
      await loadSlots(activeSlug);
      await loadBookings();
      await loadSetup();
    } finally {
      setSaving(false);
    }
  }

  async function cancelBooking(id: number) {
    if (!confirm("Cancel this booking?")) return;
    const r = await fetch(`/api/bookings?id=${id}`, { method: "DELETE" });
    if (!r.ok) {
      setError((await r.json()).error ?? "could not cancel");
      return;
    }
    await loadBookings();
    if (activeSlug) await loadSlots(activeSlug);
    await loadSetup();
  }

  const activeType = useMemo(
    () => eventTypes.find((e) => e.slug === activeSlug) ?? null,
    [eventTypes, activeSlug]
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Calendly Lite
        </span>
        {(["book", "availability", "bookings"] as const).map((t) => (
          <button
            key={t}
            data-testid={`tab-${t}`}
            onClick={() => setTab(t)}
            className={`rounded px-2 py-1 text-xs capitalize ${
              tab === t ? "bg-[#1e2635] text-white" : "text-slate-500 hover:text-slate-200"
            }`}
          >
            {t}
          </button>
        ))}
        <span data-testid="slots-total" className="ml-auto text-[10px] text-slate-500">
          {days.reduce((n, d) => n + d.slots.length, 0)} slots available
        </span>
      </header>

      {error ? (
        <div
          data-testid="error-banner"
          className="flex items-center gap-2 border-b border-red-900/50 bg-red-950/40 px-4 py-1.5 text-xs text-red-300"
        >
          <AlertTriangle size={12} /> {error}
          <button className="ml-auto underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="w-48 shrink-0 border-r border-line bg-panel p-2">
          <h3 className="mb-1 px-1 text-[10px] uppercase tracking-wider text-slate-500">
            Event types
          </h3>
          <ul className="space-y-0.5">
            {eventTypes.map((e) => (
              <li key={e.id}>
                <button
                  data-testid={`event-type-${e.slug}`}
                  onClick={() => {
                    setActiveSlug(e.slug);
                    setSelectedSlot(null);
                    setConfirmation(null);
                    // Reload explicitly instead of only clearing openDay.
                    //
                    // Clearing openDay alone collapses every day, and the effect
                    // that fetches slots runs only when activeSlug CHANGES. So
                    // clicking the event type that was already selected collapsed
                    // the calendar and nothing re-expanded it: the panel looked
                    // empty while the header still reported hundreds of slots.
                    // Calling loadSlots here also refreshes after a booking.
                    setOpenDay(null);
                    loadSlots(e.slug);
                  }}
                  className={`w-full rounded px-1.5 py-1 text-left text-xs ${
                    activeSlug === e.slug
                      ? "bg-[#1e2635] text-white"
                      : "text-slate-400 hover:bg-[#171c26]"
                  }`}
                >
                  <div className="truncate">{e.title}</div>
                  <div className="text-[9px] text-slate-600">
                    {e.duration_min} min · {e.booking_count} booked
                  </div>
                </button>
              </li>
            ))}
          </ul>

          <div className="mt-3 border-t border-line pt-2">
            <h3 className="mb-1 px-1 text-[10px] uppercase tracking-wider text-slate-500">
              New event type
            </h3>
            <input
              data-testid="new-slug"
              value={newType.slug}
              onChange={(e) => setNewType({ ...newType, slug: e.target.value })}
              placeholder="intro-call"
              className="mb-1 w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
            />
            <input
              data-testid="new-title"
              value={newType.title}
              onChange={(e) => setNewType({ ...newType, title: e.target.value })}
              placeholder="Intro call"
              className="mb-1 w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
            />
            <div className="mb-1 flex gap-1">
              <input
                data-testid="new-duration"
                type="number"
                value={newType.duration_min}
                onChange={(e) =>
                  setNewType({ ...newType, duration_min: Number(e.target.value) })
                }
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200"
              />
              <input
                data-testid="new-buffer"
                type="number"
                value={newType.buffer_min}
                onChange={(e) =>
                  setNewType({ ...newType, buffer_min: Number(e.target.value) })
                }
                className="w-full rounded border border-line bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200"
              />
            </div>
            <button
              data-testid="create-event-type"
              onClick={createEventType}
              className="flex w-full items-center justify-center gap-1 rounded bg-[#1e2635] px-2 py-1 text-[11px] text-slate-300 hover:bg-[#27334a]"
            >
              <Plus size={10} /> Create
            </button>
          </div>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          {tab === "book" ? (
            confirmation ? (
              <div
                data-testid="confirmation"
                className="mx-auto max-w-md rounded border border-emerald-900 bg-emerald-950/30 p-4"
              >
                <div className="mb-2 flex items-center gap-2 text-emerald-300">
                  <Check size={16} /> Booked
                </div>
                <p className="text-sm text-slate-200">
                  {confirmation.name}, you are confirmed for{" "}
                  <strong>{confirmation.event_title}</strong> at{" "}
                  <strong data-testid="confirmed-time">
                    {confirmation.starts_at.replace("T", " ").replace("Z", "")} UTC
                  </strong>
                  .
                </p>
                <button
                  className="mt-3 text-xs text-slate-400 underline"
                  onClick={() => setConfirmation(null)}
                >
                  book another
                </button>
              </div>
            ) : !activeType ? (
              <p className="text-sm text-slate-500">
                Create an event type to get started.
              </p>
            ) : (
              <div className="mx-auto max-w-2xl">
                <h2 className="text-lg font-semibold text-white">
                  {activeType.title}
                </h2>
                <p className="mb-1 text-xs text-slate-500">
                  {activeType.duration_min} minutes
                  {activeType.buffer_min
                    ? ` · ${activeType.buffer_min} min buffer`
                    : ""}
                </p>
                {activeType.description ? (
                  <p className="mb-3 text-sm text-slate-400">
                    {activeType.description}
                  </p>
                ) : null}

                {days.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    No availability set. Open the Availability tab and add hours.
                  </p>
                ) : (
                  <div data-testid="days" className="space-y-1">
                    {days.map((d) => (
                      <div key={d.day} className="rounded border border-line bg-panel">
                        <button
                          data-testid={`day-${d.day}`}
                          onClick={() =>
                            setOpenDay((cur) => (cur === d.day ? null : d.day))
                          }
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-slate-300"
                        >
                          {openDay === d.day ? (
                            <ChevronDown size={11} />
                          ) : (
                            <ChevronRight size={11} />
                          )}
                          <Calendar size={11} />
                          {d.day}
                          <span className="ml-auto text-slate-600">
                            {d.slots.length} slot{d.slots.length === 1 ? "" : "s"}
                          </span>
                        </button>
                        {openDay === d.day ? (
                          <div className="flex flex-wrap gap-1 border-t border-line p-2">
                            {d.slots.map((s) => {
                              const t = s.start.slice(11, 16);
                              const isSel = selectedSlot?.start === s.start;
                              return (
                                <button
                                  key={s.start}
                                  data-testid={`slot-${s.start}`}
                                  onClick={() => setSelectedSlot(s)}
                                  className={`rounded border px-2 py-1 text-[11px] ${
                                    isSel
                                      ? "border-[#4f9dff] bg-[#2563eb] text-white"
                                      : "border-line text-slate-300 hover:border-slate-500"
                                  }`}
                                >
                                  {t}
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}

                {selectedSlot ? (
                  <div className="mt-3 rounded border border-line bg-panel p-3">
                    <div className="mb-2 flex items-center gap-1 text-xs text-slate-400">
                      <Clock size={11} />
                      {selectedSlot.start.slice(0, 10)} ·{" "}
                      {selectedSlot.start.slice(11, 16)}–
                      {selectedSlot.end.slice(11, 16)} UTC
                    </div>
                    <input
                      data-testid="book-name"
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      placeholder="Your name"
                      className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                    />
                    <input
                      data-testid="book-email"
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                      placeholder="you@example.com"
                      className="mb-1 w-full rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                    />
                    <textarea
                      data-testid="book-notes"
                      value={form.notes}
                      onChange={(e) => setForm({ ...form, notes: e.target.value })}
                      placeholder="Anything to prepare?"
                      rows={2}
                      className="mb-2 w-full resize-none rounded border border-line bg-[#0e1219] px-2 py-1 text-xs text-slate-200 placeholder:text-slate-600"
                    />
                    <button
                      data-testid="confirm-booking"
                      onClick={book}
                      disabled={saving}
                      className="rounded bg-[#2563eb] px-3 py-1.5 text-xs text-white hover:bg-[#1d4ed8] disabled:opacity-40"
                    >
                      {saving ? "Booking..." : "Confirm booking"}
                    </button>
                  </div>
                ) : null}
              </div>
            )
          ) : tab === "availability" ? (
            <div className="mx-auto max-w-2xl">
              <h2 className="mb-2 text-sm text-slate-300">Weekly availability</h2>
              <p className="mb-3 text-[11px] text-slate-500">
                Times are UTC. Slots are generated inside these windows.
              </p>
              <div className="space-y-1">
                {WEEKDAYS.map((label, weekday) => {
                  const wins = availability.filter((w) => w.weekday === weekday);
                  return (
                    <div
                      key={weekday}
                      data-testid={`avail-${weekday}`}
                      className="flex items-center gap-2 rounded border border-line bg-panel px-2 py-1.5"
                    >
                      <span className="w-10 text-xs text-slate-400">{label}</span>
                      {wins.length === 0 ? (
                        <span className="text-[11px] text-slate-600">
                          unavailable
                        </span>
                      ) : (
                        wins.map((w, i) => (
                          <span
                            key={i}
                            className="flex items-center gap-1 rounded bg-[#1e2635] px-1.5 py-0.5 text-[11px] text-slate-300"
                          >
                            <input
                              type="time"
                              value={minToLabel(w.start_min)}
                              onChange={(e) => {
                                const next = availability.map((x) =>
                                  x === w
                                    ? {
                                        ...x,
                                        start_min: labelToMin(e.target.value),
                                      }
                                    : x
                                );
                                saveAvailability(next);
                              }}
                              className="w-[70px] bg-transparent text-slate-200"
                            />
                            –
                            <input
                              type="time"
                              value={minToLabel(w.end_min)}
                              onChange={(e) => {
                                const next = availability.map((x) =>
                                  x === w
                                    ? { ...x, end_min: labelToMin(e.target.value) }
                                    : x
                                );
                                saveAvailability(next);
                              }}
                              className="w-[70px] bg-transparent text-slate-200"
                            />
                            <button
                              aria-label="Remove window"
                              onClick={() =>
                                saveAvailability(availability.filter((x) => x !== w))
                              }
                              className="text-slate-600 hover:text-red-400"
                            >
                              <Trash2 size={9} />
                            </button>
                          </span>
                        ))
                      )}
                      <button
                        data-testid={`add-window-${weekday}`}
                        onClick={() => addWindow(weekday)}
                        className="ml-auto text-slate-600 hover:text-slate-300"
                      >
                        <Plus size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-2xl">
              <h2 className="mb-2 text-sm text-slate-300">Upcoming bookings</h2>
              <ul data-testid="booking-list" className="space-y-1">
                {bookings.length === 0 ? (
                  <li className="text-xs text-slate-600">Nothing booked yet.</li>
                ) : null}
                {bookings.map((b) => (
                  <li
                    key={b.id}
                    data-testid={`booking-${b.id}`}
                    className="flex items-center gap-2 rounded border border-line bg-panel px-2 py-1.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-slate-200">
                        {b.event_title} · {b.name}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {b.starts_at.replace("T", " ").replace("Z", "")} UTC ·{" "}
                        {b.email}
                      </div>
                    </div>
                    <button
                      aria-label="Cancel booking"
                      data-testid={`cancel-booking-${b.id}`}
                      onClick={() => cancelBooking(b.id)}
                      className="text-slate-600 hover:text-red-400"
                    >
                      <Trash2 size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
