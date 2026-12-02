import { test, expect } from "@playwright/test";

/**
 * The error locator.
 *
 * V8's JSON.parse gives a position for most errors, but NOT for the
 * "Unexpected token 'x', ..." family -- which is exactly the form a typo produces:
 *
 *   JSON.parse('{"a":1,"b":oops}')
 *   -> Unexpected token 'o', ..."a":1,"b":oops" is not valid JSON
 *
 * No offset, no line. On a 2000-line config file that message is useless, and reporting
 * line/column is the entire reason this tool exists. lib/json-locate.ts scans for the
 * position when the engine declines to give one.
 *
 * These tests run through the real API, so they exercise the shipped path rather than a
 * copy of the scanner.
 */
test.describe("JSON Playground — error location", () => {
  async function parse(page: import("@playwright/test").Page, input: string) {
    const r = await page.request.post("/api/tools", {
      data: { tool: "parse", input },
    });
    return await r.json();
  }

  test("a typo in a value still reports a line", async ({ page }) => {
    const body = await parse(page, '{\n  "a": 1,\n  "b": oops\n}');

    expect(body.ok).toBe(false);
    // V8 gives no position for this error; the scanner supplies one
    expect(body.line).toBe(3);
    expect(body.column).toBeGreaterThan(0);
  });

  test("a bare word is located on line 1", async ({ page }) => {
    const body = await parse(page, '{ "x": nope }');
    expect(body.ok).toBe(false);
    expect(body.line).toBe(1);
  });

  test("an unclosed object is located", async ({ page }) => {
    const body = await parse(page, '{"a":1');
    expect(body.ok).toBe(false);
    expect(body.line).toBe(1);
  });

  test("trailing garbage is located", async ({ page }) => {
    const body = await parse(page, '{"a":1} extra');
    expect(body.ok).toBe(false);
    expect(body.line).toBe(1);
  });

  test("single quotes are located", async ({ page }) => {
    const body = await parse(page, "{'a':1}");
    expect(body.ok).toBe(false);
    expect(body.line).toBe(1);
  });

  test("a typo on line 12 of a long document is located at line 12", async ({
    page,
  }) => {
    const lines = ["{"];
    for (let i = 0; i < 10; i++) lines.push(`  "key${i}": ${i},`);
    lines.push('  "broken": ???');
    lines.push("}");

    const body = await parse(page, lines.join("\n"));

    expect(body.ok).toBe(false);
    expect(body.line).toBe(12);
  });

  test("a valid document reports no error", async ({ page }) => {
    const body = await parse(page, '{"a":[1,2,{"b":true}]}');
    expect(body.ok).toBe(true);
    expect(body.line).toBeUndefined();
  });
});
