/**
 * Wiki mechanics.
 *
 * Three problems that a wiki has and a blog does not:
 *
 *   1. SLUGS. A title is not a URL. Two documents may share a title, titles contain
 *      characters a URL cannot carry, and renaming a title should not silently break
 *      every link to it. The slug is derived once and then left alone unless the
 *      author asks for a new one.
 *
 *   2. WIKI LINKS. `[[Some Document]]` has to become an edge, and the edge has to be
 *      an explicit row rather than a scan of every body at read time -- "what links
 *      here" is asked constantly and a full scan is the wrong answer.
 *
 *   3. CYCLES IN THE TREE. parent_id is a foreign key to the same table, so nothing
 *      stops A -> B -> A. A tree renderer given a cycle does not crash; it recurses
 *      until the stack dies, which looks like "the page hangs" and is much harder to
 *      diagnose than an error. The cycle has to be refused at write time.
 */

/** Turn a title into something a URL can carry. */
export function slugify(title: string): string {
  const slug = String(title ?? "")
    .normalize("NFKD")
    // keep latin letters and digits; drop accents, punctuation, emoji
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

  return slug || "untitled";
}

/**
 * Make a slug unique inside a collection without failing the write.
 *
 * A UNIQUE index is the real guard. This only chooses the next free suffix so the
 * caller gets a document instead of a constraint error, which matters because
 * "Getting started" is a title people pick twice.
 */
export function uniqueSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/**
 * Extract `[[wiki links]]` from a body.
 *
 * Deliberately simple and literal: the inner text is trimmed and de-duplicated, and
 * nothing is interpreted inside a fenced code block, because a wiki page ABOUT wiki
 * syntax must be able to show the syntax without creating links. That single case is
 * the reason this is not a one-line regex.
 */
export function extractWikiLinks(body: string): string[] {
  const withoutCode = String(body ?? "").replace(/```[\s\S]*?```/g, " ");
  const inlineWithoutCode = withoutCode.replace(/`[^`\n]*`/g, " ");

  const found = new Set<string>();
  const re = /\[\[([^\]\n]{1,200})\]\]/g;

  let match: RegExpExecArray | null;
  while ((match = re.exec(inlineWithoutCode)) !== null) {
    const target = match[1].trim();
    if (target) found.add(target);
  }
  return [...found];
}

/**
 * Would setting `candidateParentId` as the parent of `documentId` create a cycle?
 *
 * Walks UP from the candidate parent. If the walk reaches the document, the document
 * would become its own ancestor. The walk is bounded by the size of `parents` so a
 * cycle that already exists cannot hang this function -- an existing corrupt state
 * should make the check fail closed, not spin.
 */
export function wouldCycle(
  parents: Map<number, number | null>,
  documentId: number,
  candidateParentId: number | null
): boolean {
  if (candidateParentId === null) return false;
  if (candidateParentId === documentId) return true;

  const seen = new Set<number>();
  let cursor: number | null = candidateParentId;

  while (cursor !== null && cursor !== undefined) {
    if (cursor === documentId) return true;
    if (seen.has(cursor)) return true; // pre-existing cycle: refuse the write
    seen.add(cursor);
    cursor = parents.get(cursor) ?? null;
  }

  return false;
}

export interface TreeNode<T> {
  node: T;
  depth: number;
}

/**
 * Flatten documents into a depth-ordered list.
 *
 * Documents whose parent is missing or unpublished are treated as roots, because a
 * published page must never disappear from navigation merely because its parent was
 * unpublished.
 */
export function buildTree<
  T extends { id: number; parent_id: number | null; position: number },
>(documents: T[]): TreeNode<T>[] {
  const byParent = new Map<number | null, T[]>();

  const ids = new Set(documents.map((d) => d.id));

  for (const doc of documents) {
    // an orphan is promoted to root rather than dropped
    const key = doc.parent_id !== null && ids.has(doc.parent_id) ? doc.parent_id : null;
    const bucket = byParent.get(key) ?? [];
    bucket.push(doc);
    byParent.set(key, bucket);
  }

  for (const bucket of byParent.values()) {
    bucket.sort((a, b) => a.position - b.position || a.id - b.id);
  }

  const out: TreeNode<T>[] = [];
  const visited = new Set<number>();

  const walk = (parent: number | null, depth: number) => {
    for (const node of byParent.get(parent) ?? []) {
      // a cycle in stored data must not hang the renderer
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      out.push({ node, depth });
      walk(node.id, depth + 1);
    }
  };

  walk(null, 0);

  // anything unreachable through the tree is still shown, at depth 0
  for (const doc of documents) {
    if (!visited.has(doc.id)) {
      visited.add(doc.id);
      out.push({ node: doc, depth: 0 });
    }
  }

  return out;
}

export interface Segment {
  type: "text" | "link";
  value: string;
}

/**
 * Split a body into text and link segments for rendering.
 *
 * The renderer turns `link` segments into buttons and `text` segments into text
 * nodes. It never produces HTML from the body, so nothing in a wiki page can inject
 * markup -- the only structure is the one the segmenter produced.
 */
export function segmentBody(body: string): Segment[] {
  const segments: Segment[] = [];
  const re = /\[\[([^\]\n]{1,200})\]\]/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(body)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: "text", value: body.slice(lastIndex, match.index) });
    }
    segments.push({ type: "link", value: match[1].trim() });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < body.length) {
    segments.push({ type: "text", value: body.slice(lastIndex) });
  }

  return segments;
}

/** A short plain-text preview for search results. */
export function excerpt(body: string, length = 160): string {
  const text = String(body ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#*_>-]+/g, " ")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  return text.length > length ? `${text.slice(0, length).trimEnd()}...` : text;
}
