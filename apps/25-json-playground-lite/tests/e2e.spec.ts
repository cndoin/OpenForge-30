import { test, expect, Page } from "@playwright/test";

/**
 * E2E for JSON Playground Lite.
 *
 * A developer tool is judged on whether it tells the truth when the input is bad, so
 * most of these tests feed it broken input:
 *
 *   - a parse error must name a LINE and COLUMN. "Unexpected token" on a 2000-line
 *     document is not actionable.
 *   - a diff must be STRUCTURAL. A textual diff of reformatted JSON reports every line
 *     as changed and is useless.
 *   - a JWT must say plainly that the signature was NOT verified. A decoded payload that
 *     looks authoritative is how somebody concludes "it says admin, so I am admin".
 *   - CSV export must neutralise formula injection, because a cell starting with "=" is
 *     executed by Excel and Sheets when the file is opened.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

async function run(page: Page, body: Record<string, unknown>) {
  const r = await page.request.post("/api/tools", { data: body });
  return { status: r.status(), body: await r.json() };
}

function b64url(text: string): string {
  return Buffer.from(text, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

test.describe("JSON Playground — parsing", () => {
  test("valid JSON reports node and byte counts", async ({ page }) => {
    const { body } = await run(page, {
      tool: "parse",
      input: '{"a":1,"b":[1,2,3]}',
    });
    expect(body.ok).toBe(true);
    expect(body.nodes).toBe(6); // root + a + b + three array items
    expect(body.bytes).toBe(Buffer.byteLength('{"a":1,"b":[1,2,3]}', "utf8"));
  });

  test("a missing comma reports a line and column", async ({ page }) => {
    const { body } = await run(page, {
      tool: "parse",
      input: '{\n  "a": 1\n  "b": 2\n}',
    });

    expect(body.ok).toBe(false);
    // the position is the whole point of this tool
    expect(body.line).toBe(3);
    expect(body.column).toBeGreaterThan(0);
  });

  test("an error on the first line reports line 1", async ({ page }) => {
    const { body } = await run(page, { tool: "parse", input: "{oops}" });
    expect(body.ok).toBe(false);
    expect(body.line).toBe(1);
  });

  test("an error deep in a document reports the right line", async ({ page }) => {
    const lines = ['{', '  "a": 1,', '  "b": 2,', '  "c": 3,', '  "d": oops', "}"];
    const { body } = await run(page, { tool: "parse", input: lines.join("\n") });
    expect(body.ok).toBe(false);
    expect(body.line).toBe(5);
  });

  test("a trailing comma is reported, not silently accepted", async ({ page }) => {
    const { body } = await run(page, { tool: "parse", input: '{"a":1,}' });
    expect(body.ok).toBe(false);
  });

  test("empty input is refused with a readable message", async ({ page }) => {
    const { body } = await run(page, { tool: "parse", input: "   " });
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/nothing to parse/i);
  });

  test("the error message does not carry the engine's position suffix", async ({
    page,
  }) => {
    const { body } = await run(page, { tool: "parse", input: "{bad}" });
    // "in JSON at position 1" is noise once line/column are reported
    expect(body.error).not.toMatch(/at position/i);
  });
});

test.describe("JSON Playground — formatting", () => {
  test("format pretty-prints with the chosen indent", async ({ page }) => {
    const { body } = await run(page, {
      tool: "format",
      input: '{"a":1}',
      indent: 2,
    });
    expect(body.ok).toBe(true);
    expect(body.output).toBe('{\n  "a": 1\n}');
  });

  test("four-space indent differs from two", async ({ page }) => {
    const { body } = await run(page, {
      tool: "format",
      input: '{"a":1}',
      indent: 4,
    });
    expect(body.output).toBe('{\n    "a": 1\n}');
  });

  test("minify removes all whitespace", async ({ page }) => {
    const { body } = await run(page, {
      tool: "minify",
      input: '{\n  "a": 1,\n  "b": [1, 2]\n}',
    });
    expect(body.output).toBe('{"a":1,"b":[1,2]}');
  });

  test("sort orders keys recursively", async ({ page }) => {
    const { body } = await run(page, {
      tool: "sort",
      input: '{"z":1,"a":{"y":2,"b":3}}',
      indent: 2,
    });
    const parsed = JSON.parse(body.output);
    expect(Object.keys(parsed)).toEqual(["a", "z"]);
    expect(Object.keys(parsed.a)).toEqual(["b", "y"]);
  });

  test("sorting an array does not reorder it", async ({ page }) => {
    const { body } = await run(page, {
      tool: "sort",
      input: '{"list":[3,1,2]}',
      indent: 0,
    });
    // array order is data; sorting keys must not touch it
    expect(JSON.parse(body.output).list).toEqual([3, 1, 2]);
  });

  test("format on invalid JSON reports the parse error", async ({ page }) => {
    const { body } = await run(page, { tool: "format", input: "{bad}" });
    expect(body.ok).toBe(false);
    expect(body.line).toBe(1);
  });
});

test.describe("JSON Playground — structural diff", () => {
  test("identical documents produce no changes", async ({ page }) => {
    const { body } = await run(page, {
      tool: "diff",
      input: '{"a":1,"b":2}',
      other: '{"a":1,"b":2}',
    });
    expect(body.ok).toBe(true);
    expect(body.changes.length).toBe(0);
  });

  test("whitespace and key order are NOT differences", async ({ page }) => {
    const { body } = await run(page, {
      tool: "diff",
      input: '{"a":1,"b":2}',
      other: '{\n  "b": 2,\n  "a": 1\n}',
    });

    // a textual diff would report every line here and be useless
    expect(body.changes.length).toBe(0);
  });

  test("a changed value is reported at its path", async ({ page }) => {
    const { body } = await run(page, {
      tool: "diff",
      input: '{"a":1}',
      other: '{"a":2}',
    });
    expect(body.changes.length).toBe(1);
    expect(body.changes[0].path).toBe("$.a");
    expect(body.changes[0].kind).toBe("changed");
    expect(body.changes[0].before).toBe(1);
    expect(body.changes[0].after).toBe(2);
  });

  test("an added key is reported", async ({ page }) => {
    const { body } = await run(page, {
      tool: "diff",
      input: '{"a":1}',
      other: '{"a":1,"b":2}',
    });
    expect(body.changes.length).toBe(1);
    expect(body.changes[0].kind).toBe("added");
    expect(body.changes[0].path).toBe("$.b");
  });

  test("a removed key is reported", async ({ page }) => {
    const { body } = await run(page, {
      tool: "diff",
      input: '{"a":1,"b":2}',
      other: '{"a":1}',
    });
    expect(body.changes.length).toBe(1);
    expect(body.changes[0].kind).toBe("removed");
  });

  test("array items are compared by index", async ({ page }) => {
    const { body } = await run(page, {
      tool: "diff",
      input: '{"l":["a","b","c"]}',
      other: '{"l":["a","x","c"]}',
    });
    expect(body.changes.length).toBe(1);
    expect(body.changes[0].path).toBe("$.l[1]");
  });

  test("a longer array reports the added item", async ({ page }) => {
    const { body } = await run(page, {
      tool: "diff",
      input: '{"l":[1]}',
      other: '{"l":[1,2]}',
    });
    expect(body.changes.length).toBe(1);
    expect(body.changes[0].kind).toBe("added");
    expect(body.changes[0].path).toBe("$.l[1]");
  });

  test("reordering an array IS a change", async ({ page }) => {
    const { body } = await run(page, {
      tool: "diff",
      input: '{"l":[1,2]}',
      other: '{"l":[2,1]}',
    });
    // array order is data; pretending it is not would hide a real edit
    expect(body.changes.length).toBeGreaterThan(0);
  });

  test("a type change is reported once, not as a flood", async ({ page }) => {
    const { body } = await run(page, {
      tool: "diff",
      input: '{"a":{"x":1,"y":2}}',
      other: '{"a":"string"}',
    });
    expect(body.changes.length).toBe(1);
    expect(body.changes[0].kind).toBe("changed");
  });

  test("an invalid left side names the left side", async ({ page }) => {
    const { body } = await run(page, { tool: "diff", input: "{bad}", other: "{}" });
    expect(body.ok).toBe(false);
    expect(body.side).toBe("left");
  });

  test("an invalid right side names the right side", async ({ page }) => {
    const { body } = await run(page, { tool: "diff", input: "{}", other: "{bad}" });
    expect(body.ok).toBe(false);
    expect(body.side).toBe("right");
  });
});

test.describe("JSON Playground — JWT", () => {
  function makeToken(
    header: Record<string, unknown>,
    payload: Record<string, unknown>,
    signature = "c2ln"
  ): string {
    return `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}.${signature}`;
  }

  test("decodes a header and payload", async ({ page }) => {
    const token = makeToken(
      { alg: "HS256", typ: "JWT" },
      { sub: "1234", name: "Ada" }
    );

    const { body } = await run(page, { tool: "jwt", input: token });
    expect(body.ok).toBe(true);
    expect(body.algorithm).toBe("HS256");
    expect(body.payload.sub).toBe("1234");
    expect(body.payload.name).toBe("Ada");
  });

  test("always carries the not-verified warning", async ({ page }) => {
    const token = makeToken({ alg: "none" }, { admin: true });
    const { body } = await run(page, { tool: "jwt", input: token });

    // presenting a decoded token as trusted is how auth bugs ship
    expect(body.warning).toMatch(/not verified/i);
  });

  test("an expired token is reported as expired", async ({ page }) => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const token = makeToken({ alg: "HS256" }, { exp: past });

    const { body } = await run(page, { tool: "jwt", input: token });
    expect(body.expired).toBe(true);
  });

  test("a token with a future exp is not expired", async ({ page }) => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    const token = makeToken({ alg: "HS256" }, { exp: future });

    const { body } = await run(page, { tool: "jwt", input: token });
    expect(body.expired).toBe(false);
  });

  test("no exp claim is null, not false", async ({ page }) => {
    const token = makeToken({ alg: "HS256" }, { sub: "x" });
    const { body } = await run(page, { tool: "jwt", input: token });

    // "no expiry" is not "not expired"; conflating them is a security bug
    expect(body.expired).toBeNull();
  });

  test("a token with two parts is refused with a count", async ({ page }) => {
    const { body } = await run(page, { tool: "jwt", input: "aaa.bbb" });
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/three/i);
  });

  test("a non-base64 segment is refused", async ({ page }) => {
    const { body } = await run(page, { tool: "jwt", input: "!!!.???.xxx" });
    expect(body.ok).toBe(false);
  });

  test("a payload that is not JSON is refused", async ({ page }) => {
    const token = `${b64url('{"alg":"HS256"}')}.${b64url("not json")}.sig`;
    const { body } = await run(page, { tool: "jwt", input: token });
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/payload.*not valid JSON/i);
  });

  test("a UTF-8 payload decodes correctly", async ({ page }) => {
    const token = makeToken({ alg: "HS256" }, { name: "Ada Lovelace" });
    const { body } = await run(page, { tool: "jwt", input: token });
    expect(body.payload.name).toBe("Ada Lovelace");
  });
});

test.describe("JSON Playground — CSV export", () => {
  test("converts an array of objects", async ({ page }) => {
    const { body } = await run(page, {
      tool: "csv",
      input: '[{"a":1,"b":2},{"a":3,"b":4}]',
    });
    expect(body.ok).toBe(true);
    expect(body.csv).toBe("a,b\n1,2\n3,4");
    expect(body.columns).toEqual(["a", "b"]);
  });

  test("a field with a comma is quoted", async ({ page }) => {
    const { body } = await run(page, {
      tool: "csv",
      input: '[{"name":"Lovelace, Ada"}]',
    });
    expect(body.csv).toBe('name\n"Lovelace, Ada"');
  });

  test("an embedded quote is doubled", async ({ page }) => {
    const { body } = await run(page, {
      tool: "csv",
      input: '[{"quote":"He said \\"hi\\""}]',
    });
    expect(body.csv).toContain('"He said ""hi"""');
  });

  test("a newline in a field is quoted", async ({ page }) => {
    const { body } = await run(page, {
      tool: "csv",
      input: '[{"note":"line one\\nline two"}]',
    });
    expect(body.csv).toBe('note\n"line one\nline two"');
  });

  test("a formula is neutralised", async ({ page }) => {
    const { body } = await run(page, {
      tool: "csv",
      input: '[{"value":"=SUM(A1:A9)"},{"value":"+1"},{"value":"-1"},{"value":"@cmd"}]',
    });

    // Excel and Sheets EXECUTE a cell starting with = + - or @. Quoting does not stop
    // it. Exporting user data to CSV must not create a file that runs code on open.
    for (const dangerous of ["=SUM", "+1", "-1", "@cmd"]) {
      expect(body.csv).not.toMatch(new RegExp(`(^|\\n)"?\\${dangerous[0]}`, "m"));
    }
    expect(body.csv).toContain("'=SUM(A1:A9)");
    expect(body.csv).toContain("'+1");
  });

  test("rows with different keys still line up", async ({ page }) => {
    const { body } = await run(page, {
      tool: "csv",
      input: '[{"a":1},{"b":2}]',
    });

    // the header is the union, so a missing key does not shift every later column
    expect(body.csv).toBe("a,b\n1,\n,2");
  });

  test("a non-array is refused", async ({ page }) => {
    const { body } = await run(page, { tool: "csv", input: '{"a":1}' });
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/array/i);
  });

  test("an array of scalars is refused", async ({ page }) => {
    const { body } = await run(page, { tool: "csv", input: "[1,2,3]" });
    expect(body.ok).toBe(false);
  });

  test("an empty array is refused", async ({ page }) => {
    const { body } = await run(page, { tool: "csv", input: "[]" });
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/empty/i);
  });

  test("null and nested objects are handled", async ({ page }) => {
    const { body } = await run(page, {
      tool: "csv",
      input: '[{"a":null,"b":{"x":1}}]',
    });
    expect(body.ok).toBe(true);
    // A null cell is empty. An object is serialised rather than becoming
    // "[object Object]", and because that form holds a comma and quotes the CSV cell is
    // quoted with its inner quotes doubled.
    expect(body.csv).toContain('"{""x"":1}"');
    expect(body.csv).not.toContain("[object Object]");
  });
});

test.describe("JSON Playground — JSON Schema subset", () => {
  test("a valid document has no issues", async ({ page }) => {
    const { body } = await run(page, {
      tool: "schema",
      input: '{"name":"Ada","age":36}',
      schema: '{"type":"object","required":["name"],"properties":{"name":{"type":"string"},"age":{"type":"number"}}}',
    });
    expect(body.valid).toBe(true);
    expect(body.issues.length).toBe(0);
  });

  test("a missing required key is reported with its path", async ({ page }) => {
    const { body } = await run(page, {
      tool: "schema",
      input: '{"age":36}',
      schema: '{"type":"object","required":["name"]}',
    });
    expect(body.valid).toBe(false);
    expect(body.issues[0].path).toBe("$.name");
  });

  test("a wrong type reports expected and actual", async ({ page }) => {
    const { body } = await run(page, {
      tool: "schema",
      input: '{"age":"thirty"}',
      schema: '{"type":"object","properties":{"age":{"type":"number"}}}',
    });
    expect(body.valid).toBe(false);
    expect(body.issues[0].message).toMatch(/expected number, found string/i);
  });

  test("nested paths are reported", async ({ page }) => {
    const { body } = await run(page, {
      tool: "schema",
      input: '{"user":{"name":5}}',
      schema: '{"type":"object","properties":{"user":{"type":"object","properties":{"name":{"type":"string"}}}}}',
    });
    expect(body.issues[0].path).toBe("$.user.name");
  });

  test("array items are validated", async ({ page }) => {
    const { body } = await run(page, {
      tool: "schema",
      input: '{"tags":["a",5]}',
      schema: '{"type":"object","properties":{"tags":{"type":"array","items":{"type":"string"}}}}',
    });
    expect(body.valid).toBe(false);
    expect(body.issues[0].path).toBe("$.tags[1]");
  });

  test("enum membership is checked", async ({ page }) => {
    const { body } = await run(page, {
      tool: "schema",
      input: '{"status":"unknown"}',
      schema: '{"type":"object","properties":{"status":{"enum":["open","closed"]}}}',
    });
    expect(body.valid).toBe(false);
  });

  test("numeric bounds and string length are checked", async ({ page }) => {
    const tooBig = await run(page, {
      tool: "schema",
      input: '{"n":10}',
      schema: '{"type":"object","properties":{"n":{"type":"number","maximum":5}}}',
    });
    expect(tooBig.body.valid).toBe(false);

    const tooShort = await run(page, {
      tool: "schema",
      input: '{"s":"ab"}',
      schema: '{"type":"object","properties":{"s":{"type":"string","minLength":3}}}',
    });
    expect(tooShort.body.valid).toBe(false);
  });

  test("the response says plainly that it is a subset", async ({ page }) => {
    const { body } = await run(page, {
      tool: "schema",
      input: "{}",
      schema: '{"type":"object"}',
    });
    // claiming full JSON Schema support would be a lie
    expect(body.note).toMatch(/subset/i);
  });

  test("a bad schema names the schema side", async ({ page }) => {
    const { body } = await run(page, {
      tool: "schema",
      input: "{}",
      schema: "{bad}",
    });
    expect(body.ok).toBe(false);
    expect(body.side).toBe("schema");
  });
});

test.describe("JSON Playground — YAML subset", () => {
  test("a simple mapping converts", async ({ page }) => {
    const { body } = await run(page, {
      tool: "yaml",
      input: "name: Ada\nage: 36\nactive: true",
    });
    expect(body.ok).toBe(true);
    expect(body.value).toEqual({ name: "Ada", age: 36, active: true });
  });

  test("nested mappings convert", async ({ page }) => {
    const { body } = await run(page, {
      tool: "yaml",
      input: "server:\n  host: localhost\n  port: 8080",
    });
    expect(body.value).toEqual({ server: { host: "localhost", port: 8080 } });
  });

  test("a sequence of scalars converts", async ({ page }) => {
    const { body } = await run(page, {
      tool: "yaml",
      input: "tags:\n  - alpha\n  - beta",
    });
    expect(body.value).toEqual({ tags: ["alpha", "beta"] });
  });

  test("comments are ignored", async ({ page }) => {
    const { body } = await run(page, {
      tool: "yaml",
      input: "# a comment\nname: Ada\n# another\nage: 36",
    });
    expect(body.value).toEqual({ name: "Ada", age: 36 });
  });

  test("quoted strings stay strings", async ({ page }) => {
    const { body } = await run(page, {
      tool: "yaml",
      input: 'value: "123"',
    });
    expect(body.value).toEqual({ value: "123" });
  });

  test("null and tilde both mean null", async ({ page }) => {
    const { body } = await run(page, {
      tool: "yaml",
      input: "a: null\nb: ~",
    });
    expect(body.value).toEqual({ a: null, b: null });
  });

  test("a tab for indentation is refused", async ({ page }) => {
    const { body } = await run(page, {
      tool: "yaml",
      input: "server:\n\thost: localhost",
    });
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/tab/i);
  });

  test("an unsupported feature is refused by name rather than guessed", async ({
    page,
  }) => {
    const { body } = await run(page, {
      tool: "yaml",
      input: "base: &anchor\n  a: 1",
    });

    // silently misreading an anchor would be worse than saying "unsupported"
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/not supported/i);
  });

  test("empty input is refused", async ({ page }) => {
    const { body } = await run(page, { tool: "yaml", input: "   \n  \n" });
    expect(body.ok).toBe(false);
  });
});

test.describe("JSON Playground — snippets and history", () => {
  test("a snippet round-trips", async ({ page }) => {
    const name = uniq("Snippet");
    const content = '{"saved":true}';

    const created = await page.request.post("/api/snippets", {
      data: { name, kind: "json", content },
    });
    expect(created.status()).toBe(201);
    const id = (await created.json()).snippet.id as number;

    const found = await (
      await page.request.get(`/api/snippets?id=${id}`)
    ).json();
    expect(found.snippet.content).toBe(content);

    const del = await page.request.delete(`/api/snippets?id=${id}`);
    expect(del.status()).toBe(200);
  });

  test("an invalid kind is refused", async ({ page }) => {
    const r = await page.request.post("/api/snippets", {
      data: { name: "x", kind: "exe", content: "y" },
    });
    expect(r.status()).toBe(400);
  });

  test("an empty snippet is refused", async ({ page }) => {
    const r = await page.request.post("/api/snippets", {
      data: { name: "x", kind: "json", content: "   " },
    });
    expect(r.status()).toBe(400);
  });

  test("running a tool records history", async ({ page }) => {
    await run(page, { tool: "sort", input: '{"b":1,"a":2}' });

    const after = await (await page.request.get("/api/snippets")).json();
    expect(after.history[0].tool).toBe("sort");
    expect(after.history[0].ok).toBe(1);
  });

  test("a failed run records a failed history entry", async ({ page }) => {
    await run(page, { tool: "parse", input: "{bad}" });
    const data = await (await page.request.get("/api/snippets")).json();
    expect(data.history[0].ok).toBe(0);
  });

  test("an unknown tool is refused", async ({ page }) => {
    const { status, body } = await run(page, { tool: "nonsense", input: "{}" });
    expect(status).toBe(400);
    expect(body.error).toMatch(/unknown tool/i);
  });

  test("listing without an id returns the library, not a 404", async ({ page }) => {
    // Number(null) === 0 would take the detail branch
    const r = await page.request.get("/api/snippets");
    expect(r.status()).toBe(200);
    const data = await r.json();
    expect(Array.isArray(data.snippets)).toBe(true);
  });
});

test.describe("JSON Playground — UI", () => {
  test("formatting through the UI shows the result", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("tool-format").click();
    await page.getByTestId("input").fill('{"a":1,"b":[1,2]}');
    await page.getByTestId("run").click();

    await expect(page.getByTestId("output")).toContainText('"a": 1', {
      timeout: 20000,
    });
  });

  test("a parse error shows the line and column in the UI", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("tool-parse").click();
    await page.getByTestId("input").fill('{\n  "a": 1\n  "b": 2\n}');
    await page.getByTestId("run").click();

    await expect(page.getByTestId("error-banner")).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId("error-location")).toContainText("line 3");
  });

  test("the JWT warning is visible, not buried", async ({ page }) => {
    const token = `${b64url('{"alg":"none"}')}.${b64url('{"admin":true}')}.sig`;

    await page.goto("/");
    await page.getByTestId("tool-jwt").click();
    await page.getByTestId("input").fill(token);
    await page.getByTestId("run").click();

    await expect(page.getByTestId("jwt-warning")).toContainText("NOT verified", {
      timeout: 20000,
    });
  });

  test("captures screenshots", async ({ page }) => {
    // purge snippets so the sidebar documents the app, not the test run
    const existing = await (await page.request.get("/api/snippets")).json();
    for (const s of (existing.snippets ?? []) as { id: number }[]) {
      await page.request.delete(`/api/snippets?id=${s.id}`);
    }

    await page.request.post("/api/snippets", {
      data: {
        name: "webhook payload",
        kind: "json",
        content: '{"event":"invoice.paid","data":{"id":"in_123","amount":4200}}',
      },
    });
    await page.request.post("/api/snippets", {
      data: {
        name: "deploy config",
        kind: "yaml",
        content: "server:\n  host: 0.0.0.0\n  port: 8080",
      },
    });

    await page.goto("/");
    await page.getByTestId("tool-format").click();
    await page.getByTestId("input").fill(
      '{"event":"invoice.paid","data":{"id":"in_123","amount_cents":4200,"currency":"usd","customer":{"id":"cus_9","email":"ada@example.com"}},"created":1767225600}'
    );
    await page.getByTestId("run").click();
    await expect(page.getByTestId("output")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: the structural diff, which is the most distinctive tool here
    const before = {
      name: "OpenForge-30",
      version: "1.0.0",
      apps: 17,
      licence: "MIT",
      community: { discord: false },
    };
    const after = {
      name: "OpenForge-30",
      version: "1.1.0",
      apps: 24,
      community: { discord: true, forum: "https://example.com" },
    };

    await page.getByTestId("tool-diff").click();
    await page.getByTestId("diff-left").fill(JSON.stringify(before, null, 2));
    await page.getByTestId("diff-right").fill(JSON.stringify(after, null, 2));
    await page.getByTestId("input").fill(JSON.stringify(before, null, 2));
    await page.getByTestId("run").click();
    await expect(page.getByTestId("diff-list")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
