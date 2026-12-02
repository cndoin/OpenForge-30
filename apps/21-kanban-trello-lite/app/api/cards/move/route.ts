import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import { moveCard, renumberUpdates, type Positioned } from "@/lib/board";

export const dynamic = "force-dynamic";

/**
 * Move a card, possibly to another list, possibly to another position.
 *
 * THE ORDER OF OPERATIONS IS THE BUG, and this is the whole reason the route is
 * written the way it is. Three statements have to happen and they must all be inside
 * one transaction, in this order:
 *
 *   1. detach  - set list_id to the destination, WITHOUT touching position yet
 *   2. renumber the SOURCE list, closing the hole the card left
 *   3. renumber the DESTINATION list, placing the card at its new index
 *
 * If you renumber the destination before detaching, the card is counted twice and the
 * source keeps a gap. If you detach and renumber the source in separate transactions,
 * a failure in between leaves the card in the destination but the source still has a
 * hole -- and a hole means the next move computes a position that collides.
 *
 * Steps 2 and 3 renumber to contiguous 0..n-1, which is what makes the order
 * unambiguous rather than merely sortable.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson<{
      card_id?: number;
      to_list_id?: number;
      to_index?: number;
    }>(req);

    const cardId = Number(body.card_id);
    if (!Number.isInteger(cardId)) return badRequest("card_id is required");

    const toListId = Number(body.to_list_id);
    if (!Number.isInteger(toListId)) return badRequest("to_list_id is required");

    const toIndex = Number(body.to_index);
    if (!Number.isFinite(toIndex)) return badRequest("to_index is required");

    const d = db();

    const card = d
      .prepare("SELECT * FROM cards WHERE id = ?")
      .get(cardId) as { id: number; list_id: number; position: number } | undefined;
    if (!card) return notFound("card not found");

    const destination = d
      .prepare("SELECT * FROM lists WHERE id = ?")
      .get(toListId) as { id: number; board_id: number } | undefined;
    if (!destination) return notFound("destination list not found");

    const source = d
      .prepare("SELECT * FROM lists WHERE id = ?")
      .get(card.list_id) as { id: number; board_id: number } | undefined;
    if (!source) return notFound("the card's list has gone");

    // A move across boards would break the label set and the board view's assumptions,
    // and no gesture in the UI produces one.
    if (source.board_id !== destination.board_id) {
      return badRequest("a card cannot move to a list on a different board");
    }

    const sourceCards = d
      .prepare(
        "SELECT id, position FROM cards WHERE list_id = ? ORDER BY position ASC, id ASC"
      )
      .all(source.id) as Positioned[];

    // When moving within the same list, the destination IS the source minus the card.
    const destinationCards =
      source.id === destination.id
        ? sourceCards.filter((c) => c.id !== cardId)
        : (d
            .prepare(
              "SELECT id, position FROM cards WHERE list_id = ? ORDER BY position ASC, id ASC"
            )
            .all(destination.id) as Positioned[]);

    const plan = moveCard(sourceCards, destinationCards, cardId, toIndex);

    const apply = d.transaction(() => {
      // 1. detach
      d.prepare("UPDATE cards SET list_id = ? WHERE id = ?").run(
        destination.id,
        cardId
      );

      // 2. close the hole in the source (skipped when it is the same list: the
      //    destination renumber below covers it and doing both would write the card's
      //    position twice with different values)
      if (source.id !== destination.id) {
        const update = d.prepare("UPDATE cards SET position = ? WHERE id = ?");
        for (const row of renumberUpdates(plan.sourceOrder)) {
          update.run(row.position, row.id);
        }
      }

      // 3. renumber the destination
      const update = d.prepare("UPDATE cards SET position = ? WHERE id = ?");
      for (const row of renumberUpdates(plan.destinationOrder)) {
        update.run(row.position, row.id);
      }
    });

    apply();

    const finalSource = d
      .prepare("SELECT id, position FROM cards WHERE list_id = ? ORDER BY position ASC")
      .all(source.id);
    const finalDest = d
      .prepare("SELECT id, position FROM cards WHERE list_id = ? ORDER BY position ASC")
      .all(destination.id);

    return NextResponse.json({
      moved: cardId,
      source: finalSource,
      destination: finalDest,
    });
  } catch (err) {
    return handle(err);
  }
}
