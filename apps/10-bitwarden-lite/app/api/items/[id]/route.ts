import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, notFound, readJson } from "@/lib/api";
import {
  checkVerifier,
  decrypt,
  deriveKey,
  encrypt,
  masterFromRequest,
} from "@/lib/crypto";

export const dynamic = "force-dynamic";

interface ItemRow {
  id: number;
  vault_id: number;
  kind: string;
  name: string;
  username: string;
  password: string;
  url: string;
  notes: string;
  iv: string;
}

function openVaultForItem(item: ItemRow, master: string): { key: Buffer } | { error: NextResponse } {
  const d = db();
  const vault = d
    .prepare("SELECT salt, verifier FROM vaults WHERE id = ?")
    .get(item.vault_id) as { salt: string; verifier: string } | undefined;
  if (!vault) return { error: notFound("no such vault") };

  const derived = deriveKey(master, vault.salt);
  if (!checkVerifier(vault.verifier, derived.verifier)) {
    return {
      error: NextResponse.json({ error: "wrong master password" }, { status: 401 }),
    };
  }
  return { key: derived.key };
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const itemId = Number(id);
    if (!Number.isInteger(itemId)) return badRequest("bad item id");

    const master = masterFromRequest(req);
    if (!master) {
      return NextResponse.json(
        { error: "master password required in x-vault-master header" },
        { status: 401 }
      );
    }

    const d = db();
    const item = d
      .prepare("SELECT * FROM items WHERE id = ?")
      .get(itemId) as ItemRow | undefined;
    if (!item) return notFound("item not found");

    const opened = openVaultForItem(item, master);
    if ("error" in opened) return opened.error;

    const body = await readJson<{
      kind?: string;
      name?: string;
      username?: string;
      password?: string;
      url?: string;
      notes?: string;
    }>(req);

    if (body.name !== undefined) {
      const n = String(body.name).trim();
      if (!n) return badRequest("name cannot be empty");
      d.prepare("UPDATE items SET name = ? WHERE id = ?").run(n, itemId);
    }
    if (body.username !== undefined) {
      d.prepare("UPDATE items SET username = ? WHERE id = ?").run(
        String(body.username).slice(0, 500),
        itemId
      );
    }
    if (body.url !== undefined) {
      d.prepare("UPDATE items SET url = ? WHERE id = ?").run(
        String(body.url).slice(0, 500),
        itemId
      );
    }
    if (body.kind !== undefined) {
      if (!["login", "note", "card"].includes(String(body.kind))) {
        return badRequest("unknown item kind");
      }
      d.prepare("UPDATE items SET kind = ? WHERE id = ?").run(
        String(body.kind),
        itemId
      );
    }

    // Any change to the encrypted payload re-encrypts the whole blob with a fresh
    // IV. Reusing an IV with the same key is the classic GCM misuse and would
    // leak the relationship between the two plaintexts.
    if (body.password !== undefined || body.notes !== undefined) {
      const current = JSON.parse(
        decrypt(opened.key, item.iv, item.password)
      ) as { password: string; notes: string };

      const next = JSON.stringify({
        password:
          body.password !== undefined ? String(body.password) : current.password,
        notes: body.notes !== undefined ? String(body.notes) : current.notes,
      });

      const { iv, data } = encrypt(opened.key, next);
      d.prepare("UPDATE items SET password = ?, iv = ? WHERE id = ?").run(
        data,
        iv,
        itemId
      );
    }

    d.prepare("UPDATE items SET updated_at = datetime('now') WHERE id = ?").run(
      itemId
    );
    return NextResponse.json({ updated: itemId });
  } catch (err) {
    return handle(err);
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const itemId = Number(id);
    if (!Number.isInteger(itemId)) return badRequest("bad item id");

    const master = masterFromRequest(req);
    if (!master) {
      return NextResponse.json(
        { error: "master password required in x-vault-master header" },
        { status: 401 }
      );
    }

    const d = db();
    const item = d
      .prepare("SELECT * FROM items WHERE id = ?")
      .get(itemId) as ItemRow | undefined;
    if (!item) return notFound("item not found");

    const opened = openVaultForItem(item, master);
    if ("error" in opened) return opened.error;

    d.prepare("DELETE FROM items WHERE id = ?").run(itemId);
    return NextResponse.json({ deleted: itemId });
  } catch (err) {
    return handle(err);
  }
}
