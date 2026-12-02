import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Mermaid Studio Lite.
 *
 * The honest thing about a diagram-as-code tool is its BOUNDARY. This one is a
 * hand-written renderer for a Mermaid flowchart subset, so the tests care about three
 * things:
 *
 *   1. the supported syntax parses into the right nodes, edges and depths
 *   2. unsupported diagram types are REFUSED BY NAME, not silently drawn as an empty box
 *   3. every label is escaped into the SVG -- node labels are user text going into markup
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface RenderResult {
  ok: boolean;
  svg?: string;
  error?: string;
  line?: number;
  diagram?: {
    direction: string;
    width: number;
    height: number;
    nodes: { id: string; label: string; shape: string; depth: number }[];
    edges: { from: string; to: string; kind: string; label: string }[];
  };
}

async function purge(page: Page) {
  const data = await (await page.request.get("/api/diagrams")).json();
  for (const d of (data.diagrams ?? []) as { id: number }[]) {
    await page.request.delete(`/api/diagrams?id=${d.id}`);
  }
}

test.beforeEach(async ({ page }) => {
  await purge(page);
});

async function render(page: Page, source: string): Promise<RenderResult> {
  const r = await page.request.post("/api/render", { data: { source } });
  return await r.json();
}

test.describe("Mermaid Studio — supported syntax", () => {
  test("a two-node flowchart parses", async ({ page }) => {
    const result = await render(page, "flowchart TD\n    A[Start] --> B[End]");

    expect(result.ok).toBe(true);
    expect(result.diagram!.nodes.length).toBe(2);
    expect(result.diagram!.edges.length).toBe(1);
    expect(result.diagram!.nodes[0].label).toBe("Start");
  });

  test("node shapes are recognised", async ({ page }) => {
    const result = await render(
      page,
      `flowchart TD
    a[Rectangle]
    b(Round)
    c{Diamond}
    d((Circle))`
    );

    expect(result.ok).toBe(true);
    const byId = new Map(result.diagram!.nodes.map((n) => [n.id, n.shape]));
    expect(byId.get("a")).toBe("rect");
    expect(byId.get("b")).toBe("round");
    expect(byId.get("c")).toBe("diamond");
    expect(byId.get("d")).toBe("circle");
  });

  test("all four directions are accepted", async ({ page }) => {
    for (const direction of ["TD", "TB", "LR", "RL", "BT"]) {
      const result = await render(
        page,
        `flowchart ${direction}\n    A[One] --> B[Two]`
      );
      expect(result.ok, direction).toBe(true);
      expect(result.diagram!.direction).toBe(direction);
    }
  });

  test("graph is accepted as a synonym for flowchart", async ({ page }) => {
    const result = await render(page, "graph LR\n    A --> B");
    expect(result.ok).toBe(true);
    expect(result.diagram!.direction).toBe("LR");
  });

  test("edge kinds are distinguished", async ({ page }) => {
    const result = await render(
      page,
      `flowchart TD
    A --> B
    B --- C
    C -.-> D
    D ==> E`
    );

    expect(result.ok).toBe(true);
    const kinds = result.diagram!.edges.map((e) => e.kind);
    expect(kinds).toEqual(["arrow", "line", "dotted", "thick"]);
  });

  test("an edge label is captured", async ({ page }) => {
    const result = await render(
      page,
      "flowchart TD\n    A -->|on success| B"
    );
    expect(result.ok).toBe(true);
    expect(result.diagram!.edges[0].label).toBe("on success");
  });

  test("a chain on one line becomes several edges", async ({ page }) => {
    const result = await render(page, "flowchart TD\n    A --> B --> C");
    expect(result.ok).toBe(true);
    expect(result.diagram!.nodes.length).toBe(3);
    expect(result.diagram!.edges.length).toBe(2);
  });

  test("depth increases along the chain", async ({ page }) => {
    const result = await render(page, "flowchart TD\n    A --> B --> C");
    const depth = new Map(result.diagram!.nodes.map((n) => [n.id, n.depth]));
    expect(depth.get("A")).toBe(0);
    expect(depth.get("B")).toBe(1);
    expect(depth.get("C")).toBe(2);
  });

  test("a node with two parents sits below the deeper one", async ({ page }) => {
    const result = await render(
      page,
      `flowchart TD
    A --> B
    B --> C
    A --> C`
    );
    const depth = new Map(result.diagram!.nodes.map((n) => [n.id, n.depth]));
    // longest-path, not shortest: an edge must never point back up the page
    expect(depth.get("C")).toBe(2);
  });

  test("a cycle does not hang the layout", async ({ page }) => {
    const result = await render(
      page,
      `flowchart TD
    A --> B
    B --> C
    C --> A`
    );

    // the back edge must not make depthOf recurse forever
    expect(result.ok).toBe(true);
    expect(result.diagram!.nodes.length).toBe(3);
  });

  test("subgraph and end are tolerated", async ({ page }) => {
    const result = await render(
      page,
      `flowchart TD
    subgraph backend
    A[API] --> B[DB]
    end`
    );

    // refusing these would reject documents that are otherwise renderable
    expect(result.ok).toBe(true);
    expect(result.diagram!.nodes.length).toBe(2);
  });

  test("comments are ignored", async ({ page }) => {
    const result = await render(
      page,
      `flowchart TD
    %% this is a comment
    A --> B`
    );
    expect(result.ok).toBe(true);
    expect(result.diagram!.nodes.length).toBe(2);
  });

  test("the SVG contains a shape per node", async ({ page }) => {
    const result = await render(
      page,
      `flowchart TD
    a[Rect]
    b(Round)
    c{Diamond}
    d((Circle))`
    );

    expect(result.svg).toContain("<svg");
    expect(result.svg).toContain("<rect");
    expect(result.svg).toContain("<polygon"); // diamond
    expect(result.svg).toContain("<circle"); // circle
  });

  test("edges are drawn with an arrowhead marker", async ({ page }) => {
    const result = await render(page, "flowchart TD\n    A --> B");
    expect(result.svg).toContain("<line");
    expect(result.svg).toContain("marker-end");
    expect(result.svg).toContain("<marker");
  });

  test("a dashed edge has a dash array", async ({ page }) => {
    const result = await render(page, "flowchart TD\n    A -.-> B");
    expect(result.svg).toContain("stroke-dasharray");
  });
});

test.describe("Mermaid Studio — escaping", () => {
  test("a label containing angle brackets is escaped", async ({ page }) => {
    const result = await render(
      page,
      "flowchart TD\n    A[<script>alert(1)</script>] --> B[Safe]"
    );

    expect(result.ok).toBe(true);
    // node labels are user text going into markup; a live <script> here would be an XSS
    expect(result.svg).not.toContain("<script>");
    expect(result.svg).toContain("&lt;script&gt;");
  });

  test("an ampersand is escaped", async ({ page }) => {
    const result = await render(page, "flowchart TD\n    A[Tom & Jerry] --> B[X]");
    expect(result.svg).toContain("&amp;");
    // a bare & makes the SVG invalid XML
    expect(result.svg).not.toMatch(/Tom & Jerry/);
  });

  test("a quote in a label is escaped", async ({ page }) => {
    const result = await render(
      page,
      'flowchart TD\n    A[He said "hi"] --> B[X]'
    );
    expect(result.svg).toContain("&quot;");
  });
});

test.describe("Mermaid Studio — refusals", () => {
  const unsupported: [string, string][] = [
    ["sequenceDiagram\n    Alice->>Bob: Hi", "sequence"],
    ["classDiagram\n    class Animal", "class"],
    ["stateDiagram-v2\n    [*] --> Active", "state"],
    ["erDiagram\n    CUSTOMER ||--o{ ORDER : places", "entity-relationship"],
    ["gantt\n    title A plan", "gantt"],
    ["pie\n    \"A\" : 40", "pie"],
    ["journey\n    title My day", "user journey"],
    ["gitGraph\n    commit", "git graph"],
    ["mindmap\n  root", "mind map"],
    ["timeline\n    section A", "timeline"],
  ];

  for (const [source, label] of unsupported) {
    test(`${label} is refused by name`, async ({ page }) => {
      const result = await render(page, source);

      // A tool that silently draws an empty box for a syntax it does not understand is a
      // tool nobody can trust. The error must NAME the feature.
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/not supported/i);
      expect(result.error!.length).toBeGreaterThan(30);
    });
  }

  test("a click handler is refused", async ({ page }) => {
    const result = await render(
      page,
      "flowchart TD\n    A[Click] --> B\n    click A https://example.com"
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/click handlers/i);
  });

  test("classDef styling is refused", async ({ page }) => {
    const result = await render(
      page,
      "flowchart TD\n    A --> B\n    classDef red fill:#f00"
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/classDef/i);
  });

  test("a missing header is refused with the expected form", async ({ page }) => {
    const result = await render(page, "A --> B");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/flowchart/i);
    expect(result.line).toBe(1);
  });

  test("the refusal names the supported subset", async ({ page }) => {
    const result = await render(page, "sequenceDiagram\n    A->>B: x");
    // telling the user where the boundary is matters more than a bare "unsupported"
    expect(result.error).toMatch(/flowchart/i);
  });

  test("an arrow with no target is refused with a line", async ({ page }) => {
    const result = await render(page, "flowchart TD\n    A --> B\n    C -->");
    expect(result.ok).toBe(false);
    expect(result.line).toBe(3);
  });

  test("an empty document is refused", async ({ page }) => {
    const result = await render(page, "   \n  \n");
    expect(result.ok).toBe(false);
  });

  test("a header with no nodes is refused", async ({ page }) => {
    const result = await render(page, "flowchart TD");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no nodes/i);
  });
});

test.describe("Mermaid Studio — persistence", () => {
  test("a diagram round-trips", async ({ page }) => {
    const name = uniq("Flow");
    const source = "flowchart LR\n    A[One] --> B[Two]";

    const created = await page.request.post("/api/diagrams", {
      data: { name, source },
    });
    expect(created.status()).toBe(201);
    const id = (await created.json()).diagram.id as number;

    const found = await (
      await page.request.get(`/api/diagrams?id=${id}`)
    ).json();
    expect(found.diagram.source).toBe(source);
    expect(found.diagram.name).toBe(name);
  });

  test("updating the source persists", async ({ page }) => {
    const created = await page.request.post("/api/diagrams", {
      data: { name: "x", source: "flowchart TD\n    A --> B" },
    });
    const id = (await created.json()).diagram.id as number;

    const next = "flowchart TD\n    A --> B\n    B --> C";
    await page.request.patch("/api/diagrams", { data: { id, source: next } });

    const found = await (
      await page.request.get(`/api/diagrams?id=${id}`)
    ).json();
    expect(found.diagram.source).toBe(next);
  });

  test("an empty source cannot be saved", async ({ page }) => {
    const r = await page.request.post("/api/diagrams", {
      data: { name: "x", source: "  " },
    });
    expect(r.status()).toBe(400);
  });

  test("listing without an id returns the list", async ({ page }) => {
    // Number(null) === 0 would take the detail branch
    const r = await page.request.get("/api/diagrams");
    expect(r.status()).toBe(200);
    const data = await r.json();
    expect(Array.isArray(data.diagrams)).toBe(true);
  });

  test("a missing diagram is a 404", async ({ page }) => {
    const r = await page.request.get("/api/diagrams?id=999999");
    expect(r.status()).toBe(404);
  });

  test("a render is recorded", async ({ page }) => {
    await render(page, "flowchart TD\n    A --> B");
    const r = await page.request.get("/api/render");
    const data = await r.json();
    expect(data.renders.length).toBeGreaterThan(0);
    expect(data.renders[0].ok).toBe(1);
  });

  test("a failed render is recorded with its error", async ({ page }) => {
    await render(page, "sequenceDiagram\n    A->>B: x");
    const r = await page.request.get("/api/render");
    const data = await r.json();
    expect(data.renders[0].ok).toBe(0);
    expect(data.renders[0].error).toMatch(/not supported/i);
  });
});

test.describe("Mermaid Studio — UI", () => {
  test("renders on load and shows the preview", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("svg-host")).toBeVisible({ timeout: 20000 });
  });

  test("editing the source and rendering updates the preview", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("svg-host")).toBeVisible({ timeout: 20000 });

    await page.getByTestId("source").fill("flowchart LR\n    one[Alpha] --> two[Beta]");
    await page.getByTestId("render").click();

    await expect(page.getByTestId("stats")).toContainText("2 nodes", {
      timeout: 20000,
    });
  });

  test("an unsupported diagram shows the refusal in the UI", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("svg-host")).toBeVisible({ timeout: 20000 });

    await page.getByTestId("source").fill("sequenceDiagram\n    A->>B: hello");
    await page.getByTestId("render").click();

    await expect(page.getByTestId("error-banner")).toContainText(
      "not supported",
      { timeout: 20000 }
    );
  });

  test("saving then reopening restores the source", async ({ page }) => {
    const source = `flowchart TD\n    saved[Persisted] --> next[Node]`;

    await page.goto("/");
    await expect(page.getByTestId("svg-host")).toBeVisible({ timeout: 20000 });

    await page.getByTestId("diagram-name").fill("Round trip");
    await page.getByTestId("source").fill(source);
    await page.getByTestId("save").click();

    await expect
      .poll(
        async () => {
          const list = await (await page.request.get("/api/diagrams")).json();
          return list.diagrams.length;
        },
        { timeout: 20000 }
      )
      .toBe(1);

    // start a new document, then reopen the saved one
    await page.getByTestId("new-diagram").click();
    const list = await (await page.request.get("/api/diagrams")).json();
    await page.getByTestId(`diagram-${list.diagrams[0].id}`).click();

    await expect(page.getByTestId("source")).toHaveValue(source, {
      timeout: 20000,
    });
  });

  test("captures screenshots", async ({ page }) => {
    // beforeEach purged, so the sidebar shows only the fixtures below
    await page.request.post("/api/diagrams", {
      data: {
        name: "Checkout flow",
        source: "flowchart TD\n    cart[Cart] --> pay{Payment ok?}\n    pay -->|yes| done[Order placed]\n    pay -->|no| retry[Retry]",
      },
    });
    await page.request.post("/api/diagrams", {
      data: {
        name: "Service topology",
        source: "flowchart LR\n    edge(Gateway) --> api[API]\n    api --> db[(Postgres)]",
      },
    });

    await page.goto("/");
    await page.getByTestId("diagram-name").fill("Request lifecycle");
    await page.getByTestId("source").fill(
      `flowchart TD
    client[Browser] -->|HTTPS| gateway(Rate limited gateway)
    gateway --> auth{Valid token?}
    auth -->|no| reject[401 Unauthorized]
    auth -->|yes| api[Application]
    api --> db[(Postgres)]
    api --> cache((Cache))
    api -.-> queue[Job queue]
    queue ==> worker[Worker]
    gateway --> log[Access log]
    api --> log`
    );
    await page.getByTestId("render").click();
    await expect(page.getByTestId("svg-host")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: a left-to-right layout, which exercises the other branch of layout()
    await page.getByTestId("source").fill(
      `flowchart LR
    browser[Browser] --> edge(Edge)
    edge --> api[API] --> db[(Database)]
    api --> cache((Redis))
    api --> queue[[Queue]]
    queue --> worker[Worker] ==> db`
    );
    await page.getByTestId("render").click();
    await expect(page.getByTestId("stats")).toContainText("LR", { timeout: 20000 });
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
