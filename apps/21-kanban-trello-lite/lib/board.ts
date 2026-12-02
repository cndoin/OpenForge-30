/**
 * Board ordering.
 *
 * A kanban board looks like drag-and-drop UI and is actually a positioning problem,
 * and getting it wrong produces the bug everybody has seen: drop a card, and it
 * either vanishes between two others, or lands somewhere you did not put it, or two
 * cards end up with the same position and the order changes on every reload.
 *
 * The rule here is that positions are always CONTIGUOUS INTEGERS from 0 within their
 * list, renumbered after every move. That costs a few UPDATEs and buys the property
 * that matters: the order is unambiguous, deterministic and cannot drift.
 *
 * The alternative -- fractional positions with gaps -- avoids the renumbering but
 * accumulates float error and needs a rebalance eventually. For a board with tens to
 * hundreds of cards, renumbering is cheaper than the bug.
 */

export interface Positioned {
  id: number;
  position: number;
}

/**
 * Move `movedId` so that it sits at `targetIndex` among `siblings` (the cards already
 * in the destination list, excluding the moved card).
 *
 * Returns the full new order for the destination list as an array of ids. The caller
 * writes them back contiguously. Pass `targetIndex` as the length to append.
 */
export function reorder(
  siblings: Positioned[],
  movedId: number,
  targetIndex: number
): number[] {
  const ordered = [...siblings]
    .sort((a, b) => a.position - b.position || a.id - b.id)
    .filter((c) => c.id !== movedId)
    .map((c) => c.id);

  // Clamp rather than throw: a drop beyond the end is a normal gesture (drop on the
  // list background), not an error.
  const index = Math.max(0, Math.min(Math.trunc(targetIndex), ordered.length));

  ordered.splice(index, 0, movedId);
  return ordered;
}

/**
 * Renumber a list of card ids to 0..n-1.
 *
 * Always writes every row even when the value is unchanged. A conditional update
 * would be a micro-optimisation that makes the invariant depend on the comparison
 * being right in every caller.
 */
export function renumberUpdates(ids: number[]): { id: number; position: number }[] {
  return ids.map((id, index) => ({ id, position: index }));
}

/**
 * Where does a card land when it is moved between lists?
 *
 * THE ORDER OF OPERATIONS IS THE BUG. If the card is renumbered in the destination
 * before it is removed from the source, the source list keeps a hole in its
 * positions; if the source is renumbered first and the write fails, the card is in
 * neither list. So the move is: detach (set list_id, keep it in the source ordering
 * for one statement), then renumber source, then renumber destination. All inside one
 * transaction.
 */
export interface MoveResult {
  sourceOrder: number[];
  destinationOrder: number[];
}

export function moveCard(
  sourceCards: Positioned[],
  destinationCards: Positioned[],
  movedId: number,
  targetIndex: number
): MoveResult {
  const sourceOrder = sourceCards
    .sort((a, b) => a.position - b.position || a.id - b.id)
    .filter((c) => c.id !== movedId)
    .map((c) => c.id);

  return {
    sourceOrder,
    destinationOrder: reorder(destinationCards, movedId, targetIndex),
  };
}

/** Move a whole list (column) to a new index. Same rule, one level up. */
export function moveList(
  lists: Positioned[],
  movedId: number,
  targetIndex: number
): number[] {
  return reorder(lists, movedId, targetIndex);
}

export const LABEL_COLORS = [
  "#ef4444",
  "#f59e0b",
  "#84cc16",
  "#10b981",
  "#06b6d4",
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#64748b",
] as const;
