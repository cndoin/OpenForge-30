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

const KINDS = new Set(["login", "note", "card"]);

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
  created_at: string;
  updated_at: string;
}

/**
 * Open the vault with the master password supplied in a header.
 *
 * Every item endpoint does this rather than holding a session, because a session
 * would mean keeping the derived key in the process between requests. The cost is
 * that the client sends the master password each time; the benefit is that no key
 * outlives the request that needed it. That tradeoff is stated in the README
 * rather than hidden.
 */
function openVault(
  vaultId: number,
  master: string
): { key: Buffer } | { error: NextResponse } {
  const d = db();
  const vault = d
    .prepare("SELECT salt, verifier FROM vaults WHERE id = ?")
    .get(vaultId) as { salt: string; verifier: string } | undefined;

  if (!vault) {
    return { error: notFound("no such vault") };
  }

  const derived = deriveKey(master, vault.salt);
  if (!checkVerifier(vault.verifier, derived.verifier)) {
    return {
      error: NextResponse.json(
        { error: "wrong master password" },
        { status: 401 }
      ),
    };
  }

  return { key: derived.key };
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const vaultId = Number(id);
    if (!Number.isInteger(vaultId)) return badRequest("bad vault id");

    const master = masterFromRequest(req);
    if (!master) {
      return NextResponse.json(
        { error: "master password required in x-vault-master header" },
        { status: 401 }
      );
    }

    const opened = openVault(vaultId, master);
    if ("error" in opened) return opened.error;

    const rows = db()
      .prepare("SELECT * FROM items WHERE vault_id = ? ORDER BY name ASC, id ASC")
      .all(vaultId) as ItemRow[];

    const items = [];
    const failed: number[] = [];

    for (const row of rows) {
      try {
        const plaintext = decrypt(opened.key, row.iv, row.password);
        const secret = JSON.parse(plaintext) as {
          password: string;
          notes: string;
        };
        items.push({
          ...row,
          password: secret.password ?? "",
          notes: secret.notes ?? "",
          iv: undefined,
        });
      } catch {
        // A row that will not decrypt is reported rather than silently skipped:
        // it means the master password is right but this row is corrupt or was
        // written with a different key, and pretending it does not exist would
        // look like data loss.
        failed.push(row.id);
      }
    }

    return NextResponse.json({ items, failed });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const vaultId = Number(id);
    if (!Number.isInteger(vaultId)) return badRequest("bad vault id");

    const master = masterFromRequest(req);
    if (!master) {
      return NextResponse.json(
        { error: "master password required in x-vault-master header" },
        { status: 401 }
      );
    }

    const opened = openVault(vaultId, master);
    if ("error" in opened) return opened.error;

    const body = await readJson<{
      kind?: string;
      name?: string;
      username?: string;
      password?: string;
      url?: string;
      notes?: string;
    }>(req);

    const name = String(body.name ?? "").trim();
    if (!name) return badRequest("name is required");
    if (name.length > 200) return badRequest("name too long");

    const kind = KINDS.has(String(body.kind)) ? String(body.kind) : "login";

    // The password and notes are encrypted together in one payload so there is a
    // single authenticated blob per item. Encrypting them separately would double
    // the IV/tag bookkeeping and let one field be swapped between rows without the
    // other noticing.
    const secret = JSON.stringify({
      password: String(body.password ?? ""),
      notes: String(body.notes ?? ""),
    });
    const { iv, data } = encrypt(opened.key, secret);

    const d = db();
    const info = d
      .prepare(
        `INSERT INTO items (vault_id, kind, name, username, password, url, notes, iv)
         VALUES (?, ?, ?, ?, ?, ?, '', ?)`
      )
      .run(
        vaultId,
        kind,
        name,
        String(body.username ?? "").slice(0, 500),
        data,
        String(body.url ?? "").slice(0, 500),
        iv
      );

    return NextResponse.json({ id: info.lastInsertRowid }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}
