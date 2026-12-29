import MarkdownIt, { type Token } from "markdown-it";

/** Strip comments without changing inline code or backslash escapes. A comment spanning
 * lines makes the rest of this paragraph ambiguous, even when another paragraph follows. */
const withoutComments = (line: string) => {
  // Where the runs of each length begin, last first, listed once so a run nothing closes costs no second pass.
  let runs: Map<number, number[]> | undefined;
  const closeOf = (length: number, from: number) => {
    if (!runs) {
      runs = new Map();
      for (let end = 0, start = line.indexOf("`"); start >= 0; start = line.indexOf("`", end)) {
        for (end = start + 1; line[end] === "`"; ) end++;
        const starts = runs.get(end - start);
        if (starts) starts.push(start);
        else runs.set(end - start, [start]);
      }
      for (const starts of runs.values()) starts.reverse();
    }
    const starts = runs.get(length) ?? [];
    while (starts.length > 0 && starts[starts.length - 1]! < from) starts.pop();
    return starts[starts.length - 1];
  };
  const token = /\\.|`+|<!--/g;
  let shown = "";
  let start = 0;
  for (let match = token.exec(line); match; match = token.exec(line)) {
    const [mark] = match;
    if (mark[0] === "\\") continue;
    if (mark === "<!--") {
      shown += line.slice(start, match.index);
      // The closing can overlap the opening in `<!-->` and `<!--->`.
      const end = line.indexOf("-->", match.index + 2);
      if (end < 0) return { shown, ambiguous: true };
      start = token.lastIndex = end + 3;
    } else {
      const close = closeOf(mark.length, token.lastIndex);
      if (close !== undefined) token.lastIndex = close + mark.length;
    }
  }
  return { shown: shown + line.slice(start), ambiguous: false };
};

/** How far a line is indented, with a tab reaching the next multiple of four as Markdown counts it. */
const columnOf = (line: string) => {
  let column = 0;
  for (const character of line) {
    if (character === " ") column += 1;
    else if (character === "\t") column += 4 - (column % 4);
    else break;
  }
  return column;
};

const markdown = new MarkdownIt("commonmark");
// At its nesting limit markdown-it discards the rest of the document. Stop nesting a line
// before that happens so even thousands of markers cannot hide a later top-level fence.
markdown.block.ruler.before("blockquote", "limit", (state, start) => {
  if (state.level + 2 < state.md.options.maxNesting) return false;
  state.line = start + 1;
  return true;
});

/** Use Markdown's block boundaries to keep examples and comments local to their containers.
 * Yield the original spelling elsewhere, and undefined where an item cannot be read safely. */
function* visibleLines(body: string) {
  const lines = body.split("\n");
  const blocks: Token[] = [];
  markdown.block.parse(body, markdown, {}, blocks);
  let next = 0;
  // Let the parser decide where the outer item ends. Marker width, tabs,
  // padding and lazy paragraph continuations all affect that boundary.
  let item: Token["map"] = null;
  const lineAt = (at: number, text = lines[at]) => ({
    text, startsItem: at === item?.[0], inItem: item !== null && at < item[1],
  });
  for (let i = 0; i < blocks.length; i++) {
    const { type, map, content, level } = blocks[i];
    if (!map || map[0] < next) continue;
    const [first, after] = map;
    while (next < first) yield lineAt(next++);
    if (type === "list_item_open" && level === 1) {
      item = map;
      continue;
    }
    if (type === "blockquote_open" && !level) {
      yield lineAt(first, ">");
    } else if (type === "fence" || (level && (type === "heading_open" || type === "hr")) ||
        (type === "code_block" && (blocks[i - 1]?.type === "list_item_open" || /^[ \t]*(?:`{3}|~{3})/m.test(content)))) {
      // Keep indented continuations of prose, but never read a code example as
      // the item itself or truncate an item at its own heading or rule.
      yield level ? undefined : lineAt(first, "");
    } else if (type === "html_block" && !content.trimStart().startsWith("<!--")) {
      // Raw HTML can itself contain example headings and lists.
      yield undefined;
    } else if (type === "html_block") {
      // Keep any list marker before the comment. Removing a comment cannot turn
      // the text after it into a new heading or list marker.
      const prefix = lines[first].slice(0, lines[first].indexOf("<!--"));
      const last = lines[after - 1];
      const end = last.indexOf("-->");
      const { shown, ambiguous } = withoutComments(end < 0 ? "" : last.slice(end + 3));
      const line = shown.trim() ? prefix + shown : "";
      if (ambiguous || (!prefix.trim() && (HEADING.test(line) || BULLET.test(line)))) yield undefined;
      else yield lineAt(first, line);
    } else if (type === "inline" && content.includes("<!--")) {
      for (let at = first; at < after; at++) {
        const { shown, ambiguous } = withoutComments(lines[at]);
        yield lineAt(at, shown);
        if (ambiguous) {
          yield undefined;
          break;
        }
      }
    } else continue;
    next = after;
  }
  while (next < lines.length) yield lineAt(next++);
}

const HEADING = /^ {0,3}(?:#{1,6}(?:\s|$)|\*\*\S)/;
/** The contractor's verification section has a known label. Other bold labels
 * in a wrapped paragraph could be qualifications, such as "**Only:** admins". */
const VERIFY = /^ {0,3}\*\*verify(?::\*\*|\*\*:)/i;
const LABEL = /^ {0,3}\*\*[^*]+(?::\*\*|\*\*:)/;
/** Bold that is the whole line with no colon, which could as well qualify the line above as head what follows. */
const BOLD = /^ {0,3}\*\*[^*]+\*\*\.?$/;
/** However its words are joined: "out-of-scope", "non goals". */
const WORDS = "(?:out[- ]+of[- ]+scope|not[- ]+in[- ]+scope|non[- ]?goals?)";
/** A label for what isn't wanted. An item that starts with it isn't a criterion. */
const EXCLUSION_ITEM = new RegExp(String.raw`^\s*(?:\*\*)?${WORDS}\s*(?:\*\*\s*)?:`, "i");
/** The label anywhere in a criterion, however it's emphasised, where it takes back part of what the criterion asks for. */
const EXCLUSION_WITHIN = new RegExp(String.raw`(?<![a-z0-9])${WORDS}\s*(?:[*_]{1,2}\s*)?:`, "i");
/** The label as a `#` heading, or as the whole line however it's emphasised, which need no colon. */
const EXCLUSION_HEADING = new RegExp(String.raw`^\s*(?:#{1,6}\s+(?:\*\*)?${WORDS}\b|[*_]{0,2}${WORDS}\s*[*_]{0,2}$)`, "i");
const excludes = (text: string) => EXCLUSION_ITEM.test(text) || EXCLUSION_HEADING.test(text);
/** Says what's excluded on its own line. Any other mark heads what follows it. */
const excludesOnItsLine = (text: string) => EXCLUSION_ITEM.test(text) && !/:(?:\*\*)?$/.test(text);
const BULLET = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)(?:\[[ xX]\](?:[ \t]+|$))?/;
const ACCEPTANCE = /^(\*\*)?acceptance(?:\s+criteria)?\s*(?:\([^)]*\))?[.:]?\1[.:]?$/i;

/**
 * The first list under an "Acceptance" or "Acceptance criteria" heading, bold or `#`. Anything
 * before the list reads as no criteria, since the text could be "Out of scope:", and a judge
 * checking work against the wrong list is worse than one sent back to the issue.
 */
export const acceptanceOf = (body: string): ReadonlyArray<string> => {
  let found = false;
  const criteria: string[] = [];
  let indent = 0;
  let blank = true;
  // Markdown keeps U+2028 and U+2029 inside a line, unlike JavaScript's dot and end anchor.
  const text = body.replace(/[\u2028\u2029]/g, " ").replace(/\r\n?/g, "\n");
  for (const raw of visibleLines(text)) {
    // Code inside an item or an ambiguous comment only matters from the heading on.
    if (raw === undefined) {
      if (found) return [];
      continue;
    }
    const line = raw.text.trimEnd();
    if (!found) {
      // An unindented bold section label may directly follow the preceding list.
      if ((!raw.inItem || line.startsWith("**")) && HEADING.test(line)) {
        const title = line.trimStart().replace(/^#{1,6}\s+/, "").replace(/\s#+$/, "").trimEnd().replace(/^[^\p{L}*]+/u, "");
        found = ACCEPTANCE.test(title);
      }
      continue;
    }
    if (raw.startsItem) {
      indent = columnOf(line);
      const item = line.replace(BULLET, "").trim();
      // "Out of scope:" on its own is a heading written as an item, so what follows is excluded too.
      if (excludes(item) && !excludesOnItsLine(item)) break;
      // Even an empty checkbox starts a new item. Its text can be on the next line.
      criteria.push(item);
      blank = false;
      continue;
    }
    if (line === "") {
      blank = true;
      continue;
    }
    if (criteria.length === 0) break;
    const column = columnOf(line);
    const deeper = column > indent;
    if (!raw.inItem) {
      // An indented exclusion just outside a list is ambiguous about its scope.
      if (blank && column >= indent + 2 && excludes(line)) return [];
      break;
    }
    // Inside an item, where an exclusion ends depends on how Markdown nests what follows it. Reading on
    // would be a guess, and no criteria are better than wrong ones.
    if (deeper && excludes(line.replace(BULLET, ""))) return [];
    if (!deeper && (VERIFY.test(line) || excludes(line))) break;
    // With no blank line before it, a bold line or one ending in a colon could qualify the item above
    // or head what follows, and reading it either way would be a guess.
    if (!deeper && (LABEL.test(line) || BOLD.test(line) || line.endsWith(":"))) return [];
    criteria[criteria.length - 1] += ` ${line.trimStart()}`;
    blank = false;
  }
  const kept = criteria.map((criterion) => criterion.trimStart()).filter((criterion) => criterion && !EXCLUSION_ITEM.test(criterion));
  // Past a criterion's start, where the exclusion ends is a guess, as it is nested.
  return kept.some((criterion) => EXCLUSION_WITHIN.test(criterion)) ? [] : kept;
};
