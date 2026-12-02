/**
 * Locate the first structural error in a JSON document.
 *
 * WHY THIS EXISTS: V8's JSON.parse gives a position for most errors, but NOT for the
 * "Unexpected token 'x', ..." form, which is exactly the form a typo produces:
 *
 *   JSON.parse('{"a":1,"b":oops}')
 *   -> Unexpected token 'o', ..."a":1,"b":oops" is not valid JSON
 *
 * No offset, no line. On a 2000-line config file that message is useless, and reporting
 * line/column is the entire reason this tool exists. So when the engine declines to say
 * where, a small scanner says where.
 *
 * The scanner is a strict JSON tokeniser with a position: it walks the source, tracks
 * line and column, and returns the offset of the first character that cannot continue a
 * valid document. It is NOT a second parser competing with JSON.parse -- it only runs
 * when JSON.parse has already failed, and its answer is presented as "around line N",
 * not as authority.
 */

export interface JsonErrorLocation {
  offset: number;
  line: number;
  column: number;
}

/**
 * Return the offset of the first invalid character, or null when the scanner cannot find
 * one (in which case the caller reports no position rather than a wrong one).
 */
export function findJsonErrorOffset(text: string): JsonErrorLocation | null {
  const source = String(text ?? "");
  let i = 0;

  const isWhitespace = (ch: string) =>
    ch === " " || ch === "\t" || ch === "\n" || ch === "\r";

  function skipWhitespace() {
    while (i < source.length && isWhitespace(source[i])) i++;
  }

  function fail(): JsonErrorLocation {
    return positionOf(i);
  }

  function positionOf(offset: number): JsonErrorLocation {
    const before = source.slice(0, offset);
    const lines = before.split("\n");
    return {
      offset,
      line: lines.length,
      column: lines[lines.length - 1].length + 1,
    };
  }

  function scanString(): boolean {
    // assumes source[i] === '"'
    i++;
    while (i < source.length) {
      const ch = source[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "\n") return false; // an unescaped newline inside a string
      if (ch === '"') {
        i++;
        return true;
      }
      i++;
    }
    return false;
  }

  function scanNumber(): boolean {
    const start = i;
    if (source[i] === "-") i++;
    if (!/[0-9]/.test(source[i] ?? "")) {
      i = start;
      return false;
    }
    if (source[i] === "0") i++;
    else while (/[0-9]/.test(source[i] ?? "")) i++;

    if (source[i] === ".") {
      i++;
      if (!/[0-9]/.test(source[i] ?? "")) return false;
      while (/[0-9]/.test(source[i] ?? "")) i++;
    }
    if (source[i] === "e" || source[i] === "E") {
      i++;
      if (source[i] === "+" || source[i] === "-") i++;
      if (!/[0-9]/.test(source[i] ?? "")) return false;
      while (/[0-9]/.test(source[i] ?? "")) i++;
    }
    return true;
  }

  function scanLiteral(word: string): boolean {
    if (source.slice(i, i + word.length) !== word) return false;
    i += word.length;
    return true;
  }

  /** Returns false and leaves `i` at the offending character on failure. */
  function scanValue(depth: number): boolean {
    if (depth > 200) return false;
    skipWhitespace();
    if (i >= source.length) return false;

    const ch = source[i];

    if (ch === "{") {
      i++;
      skipWhitespace();
      if (source[i] === "}") {
        i++;
        return true;
      }
      for (;;) {
        skipWhitespace();
        if (source[i] !== '"') return false;
        if (!scanString()) return false;
        skipWhitespace();
        if (source[i] !== ":") return false;
        i++;
        if (!scanValue(depth + 1)) return false;
        skipWhitespace();
        if (source[i] === ",") {
          i++;
          continue;
        }
        if (source[i] === "}") {
          i++;
          return true;
        }
        return false;
      }
    }

    if (ch === "[") {
      i++;
      skipWhitespace();
      if (source[i] === "]") {
        i++;
        return true;
      }
      for (;;) {
        if (!scanValue(depth + 1)) return false;
        skipWhitespace();
        if (source[i] === ",") {
          i++;
          continue;
        }
        if (source[i] === "]") {
          i++;
          return true;
        }
        return false;
      }
    }

    if (ch === '"') return scanString();
    if (ch === "t") return scanLiteral("true");
    if (ch === "f") return scanLiteral("false");
    if (ch === "n") return scanLiteral("null");
    if (ch === "-" || /[0-9]/.test(ch)) return scanNumber();

    return false;
  }

  skipWhitespace();
  if (i >= source.length) return positionOf(i);

  const ok = scanValue(0);
  if (!ok) return fail();

  skipWhitespace();
  if (i < source.length) return positionOf(i);

  return null;
}
