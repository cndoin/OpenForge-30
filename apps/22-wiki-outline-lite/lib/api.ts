import { NextResponse } from "next/server";

/**
 * Small shared helpers so every route returns the same error shape.
 *
 * A client (and an E2E test) should not have to know that this app returns
 * { error: string } in one route and a bare string in another.
 */
export function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

export function notFound(message = "not found") {
  return NextResponse.json({ error: message }, { status: 404 });
}

export function ok<T>(data: T, status = 200) {
  return NextResponse.json(data, { status });
}

export async function readJson<T = unknown>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new BadRequest("body must be valid JSON");
  }
}

export class BadRequest extends Error {}

export function handle(err: unknown) {
  if (err instanceof BadRequest) return badRequest(err.message);
  console.error(err);
  return NextResponse.json({ error: "internal error" }, { status: 500 });
}
