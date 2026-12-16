/**
 * Translate the Python regular expressions used by the desktop detector into JavaScript.
 *
 * The desktop rules were written for Python's `re`. Differences handled here:
 *  - `(?-i:...)` and `(?i:...)` scoped flags (not available in older JS engines): the inner text is rewritten
 *    so letters match both cases ("ab" -> "[aA][bB]"), or left alone for the case-sensitive form.
 *  - `\w` and `\b` are Unicode-aware in Python (names like "Müller"), ASCII-only in JS.
 *  - `(?P<name>...)` named groups, `\Z` end of text.
 *  - JS `u`-mode rejects escapes of ordinary punctuation (`\"`, `\'`, `\#`), which Python accepts.
 */

const W = "\\p{L}\\p{N}_";
const BOUNDARY = `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`;
const SYNTAX = new Set("^$\\.*+?()[]{}|/".split(""));
const VALID_ESCAPE_LETTERS = new Set("dDsSwWbBnrtfv0uxcpPk123456789".split(""));

function caseless(c: string): string {
  const lo = c.toLowerCase();
  const up = c.toUpperCase();
  return lo !== up ? `[${lo}${up}]` : c;
}

/** Rewrite a character-class body (between [ and ]) so letters and letter ranges match both cases. */
function caseClass(body: string): string {
  if (body.includes("\\p{")) return body; // contains a Unicode property: leave as is
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\\") {
      out += c + (body[i + 1] ?? "");
      i++;
      continue;
    }
    if (body[i + 1] === "-" && i + 2 < body.length && body[i + 2] !== "\\") {
      const hi = body[i + 2];
      out += `${c}-${hi}`;
      if (/[A-Za-z]/.test(c) && /[A-Za-z]/.test(hi)) {
        const swap = (x: string) => (x === x.toLowerCase() ? x.toUpperCase() : x.toLowerCase());
        out += `${swap(c)}-${swap(hi)}`;
      }
      i += 2;
      continue;
    }
    out += c;
    if (/[A-Za-z]/.test(c)) out += c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase();
  }
  return out;
}

export function py(src: string): string {
  let out = "";
  const stack: boolean[] = []; // case-insensitive state to restore at each ")"
  let ci = false;
  let inClass = false;
  let classBody = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inClass) {
      if (c === "\\") {
        const n = src[i + 1] ?? "";
        i++;
        if (n === "U" && /^[0-9a-fA-F]{8}$/.test(src.slice(i + 1, i + 9))) {
          classBody += "\\u{" + src.slice(i + 1, i + 9).replace(/^0+(?=.)/, "") + "}";
          i += 8;
        } else if (n === "w") classBody += `${W}`;
        else if (n === "-" || n === "]" || n === "[" || n === "\\" || n === "^") classBody += "\\" + n;
        else if (/[A-Za-z0-9]/.test(n)) classBody += "\\" + n;
        else if (n === "/" || n === ".") classBody += n;
        else classBody += n;
        continue;
      }
      if (c === "]") {
        out += "[" + (ci ? caseClass(classBody) : classBody) + "]";
        inClass = false;
        classBody = "";
        continue;
      }
      classBody += c === "[" ? "\\[" : c;
      continue;
    }
    if (c === "\\") {
      const n = src[i + 1] ?? "";
      i++;
      if (n === "U" && /^[0-9a-fA-F]{8}$/.test(src.slice(i + 1, i + 9))) {
        out += "\\u{" + src.slice(i + 1, i + 9).replace(/^0+(?=.)/, "") + "}";
        i += 8;
      } else if (n === "w") out += `[${W}]`;
      else if (n === "W") out += `[^${W}]`;
      else if (n === "b") out += BOUNDARY;
      else if (n === "Z") out += "(?![\\s\\S])";
      else if (n === "A") out += "(?<![\\s\\S])";
      else if (SYNTAX.has(n)) out += "\\" + n;
      else if (VALID_ESCAPE_LETTERS.has(n)) {
        if (n === "u" && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 1, i + 5))) {
          out += "\\u" + src.slice(i + 1, i + 5);
          i += 4;
        } else {
          out += "\\" + n;
        }
      } else out += n; // \" \' \# \- and similar: the plain character
      continue;
    }
    if (c === "[") {
      inClass = true;
      classBody = "";
      if (src[i + 1] === "^") {
        classBody = "^";
        i++;
      }
      continue;
    }
    if (c === "(") {
      stack.push(ci);
      if (src.startsWith("(?-i:", i)) {
        out += "(?:";
        ci = false;
        i += 4;
      } else if (src.startsWith("(?i:", i)) {
        out += "(?:";
        ci = true;
        i += 3;
      } else if (src.startsWith("(?P<", i)) {
        out += "(?<";
        i += 3;
      } else {
        out += "(";
      }
      continue;
    }
    if (c === ")") {
      ci = stack.pop() ?? false;
      out += ")";
      continue;
    }
    if (c === "{") {
      // quantifier like {1,5} or {2,}; a literal brace would be rejected in u-mode
      const m = /^\{\d*,?\d*\}/.exec(src.slice(i));
      if (m) {
        out += m[0];
        i += m[0].length - 1;
      } else out += "\\{";
      continue;
    }
    if (c === "}") {
      out += "\\}";
      continue;
    }
    if (ci && /[A-Za-z]/.test(c)) {
      out += caseless(c);
      continue;
    }
    out += c;
  }
  return out;
}

/** Build a RegExp from a Python pattern. Flags: i, m (^ and $ per line), s (dot matches newline). Always unicode. */
export function rx(src: string, flags = ""): RegExp {
  const f = new Set(flags.split(""));
  f.add("u");
  f.delete("g");
  return new RegExp(py(src), [...f].join(""));
}

export interface Match {
  index: number;
  end: number;
  text: string;
  groups: Record<string, string | undefined>;
  /** [start, end] of each named group (needs the d flag) */
  spans: Record<string, [number, number] | undefined>;
  groupSpans: Array<[number, number] | undefined>;
}

/** Iterate over every match of a global RegExp, with the span of each named group. */
export function* finditer(re: RegExp, text: string): Generator<Match> {
  const r = new RegExp(re.source, [...new Set((re.flags + "gd").split(""))].join(""));
  let m: RegExpExecArray | null;
  while ((m = r.exec(text))) {
    if (m[0] === "") {
      r.lastIndex++;
      continue;
    }
    const idx = (m as RegExpExecArray & { indices: Array<[number, number] | undefined> & { groups?: Record<string, [number, number]> } }).indices;
    yield {
      index: m.index,
      end: m.index + m[0].length,
      text: m[0],
      groups: m.groups ?? {},
      spans: idx.groups ?? {},
      groupSpans: Array.from(idx),
    };
  }
}
