import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, handle, readJson } from "@/lib/api";
import {
  checkVerifier,
  deriveKey,
  newSalt,
  validateMaster,
} from "@/lib/crypto";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    // Never return salt and verifier to the client: the verifier is what an
    // attacker needs to mount an offline attack, and there is no reason for the
    // browser to have it.
    const vaults = db()
      .prepare(
        `SELECT v.id, v.name, v.created_at,
                (SELECT COUNT(*) FROM items i WHERE i.vault_id = v.id) AS item_count
         FROM vaults v ORDER BY v.id ASC`
      )
      .all();
    return NextResponse.json({ vaults });
  } catch (err) {
    return handle(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{ name?: string; master?: string }>(req);

    const name = String(body.name ?? "My vault").trim() || "My vault";
    if (name.length > 120) return badRequest("name too long");

    const master = String(body.master ?? "");
    const problem = validateMaster(master);
    if (problem) return badRequest(problem);

    const salt = newSalt();
    const { verifier } = deriveKey(master, salt);

    const d = db();
    const info = d
      .prepare("INSERT INTO vaults (name, salt, verifier) VALUES (?, ?, ?)")
      .run(name, salt, verifier);

    const vault = d
      .prepare("SELECT id, name, created_at FROM vaults WHERE id = ?")
      .get(info.lastInsertRowid);
    return NextResponse.json({ vault }, { status: 201 });
  } catch (err) {
    return handle(err);
  }
}

/** Verify a master password without opening a vault — used by the unlock screen. */
export async function PUT(req: Request) {
  try {
    const body = await readJson<{ vault_id?: number; master?: string }>(req);
    const vaultId = Number(body.vault_id);
    if (!Number.isInteger(vaultId)) return badRequest("vault_id is required");

    const master = String(body.master ?? "");
    if (!master) return badRequest("master password is required");

    const d = db();
    const vault = d
      .prepare("SELECT salt, verifier FROM vaults WHERE id = ?")
      .get(vaultId) as { salt: string; verifier: string } | undefined;
    if (!vault) return badRequest("no such vault");

    const derived = deriveKey(master, vault.salt);
    if (!checkVerifier(vault.verifier, derived.verifier)) {
      return NextResponse.json(
        { error: "wrong master password" },
        { status: 401 }
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return handle(err);
  }
}
