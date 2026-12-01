// What the page generator reads of a guide's Markdown, by the CommonMark rules
// for the constructs it relies on: fenced code blocks, ATX headings, inline
// code and inline links. A construct it does not read is refused by line
// (`unreadable`), so a guide is never silently misread.

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const NOT_A_PARAGRAPH =
  /^\s*(?:#|>|\||[-*+](?:\s|$)|\d{1,9}[.)]\s|(?:=+|-+)\s*$)/;
const DEFINITION = /^ {0,3}\[[^\]]+\]:/;
const TITLE = /^(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/;
const ABSOLUTE = /^([a-z][a-z0-9+.-]*:|\/\/)/i;
/** What stands in for a character of code in a masked text: no bracket, no backtick, no line break. */
const CODE = "\0";

/** The fence a line opens: backticks or tildes, at most three spaces in; a backtick fence carries no backtick after it. */
function opened(line) {
  const [, , run, info] = FENCE.exec(line) ?? [];

  return !run || (run[0] === "`" && info.includes("`"))
    ? null
    : { mark: run[0], length: run.length };
}

/** A block is closed only by a fence of its own mark, at least as long, with nothing after it. */
function closes(line, open) {
  const [, , run, rest] = FENCE.exec(line) ?? [];

  return (
    Boolean(run) &&
    run[0] === open.mark &&
    run.length >= open.length &&
    rest.trim() === ""
  );
}

/** The block that is open after a line, given the one open before it. */
function after(open, line) {
  if (!open) {
    return opened(line);
  }

  return closes(line, open) ? null : open;
}

/** Every line with its number, whether it is code (a fence line or inside a fenced block) and whether it is inside a block (after the fence that opened it). A block left open runs to the end. */
export function lines(markdown) {
  let open = null;

  return markdown.split("\n").map((line, index) => {
    const wasOpen = open;

    open = after(wasOpen, line);

    return {
      line,
      n: index + 1,
      code: Boolean(wasOpen ?? open),
      inside: Boolean(wasOpen),
    };
  });
}

/** The level and text of an ATX heading, or null: up to three spaces in, one to six hashes, closing hashes dropped. */
export function heading(line) {
  const [, hashes, text] = HEADING.exec(line) ?? [];

  return hashes ? { level: hashes.length, text: (text ?? "").trim() } : null;
}

/**
 * The text with every character of code blanked and every line break kept, so
 * each place in it is the same place in the guide: fenced blocks whole, and
 * inline code spans, which may run over a line break but not over a blank line.
 */
export function withoutCode(markdown) {
  const paragraphs = [];

  for (const { line, code } of lines(markdown)) {
    const prose = !code && line.trim() !== "";
    const last = paragraphs.at(-1);

    if (prose && last?.prose) {
      last.text += `\n${line}`;
    } else {
      paragraphs.push({ prose, text: code ? blank(line) : line });
    }
  }

  return paragraphs
    .map(({ prose, text }) => (prose ? withoutSpans(text) : text))
    .join("\n");
}

function blank(text) {
  return text.replace(/[^\n]/g, CODE);
}

/** One paragraph with its inline code spans blanked; a run of backticks with no equal run after it is plain text. */
function withoutSpans(paragraph) {
  let masked = "";

  for (let at = 0; at < paragraph.length;) {
    const run = /^`+/.exec(paragraph.slice(at))?.[0] ?? "";
    const end = run ? closingRun(paragraph, at + run.length, run.length) : -1;
    const taken =
      end < 0 ? run || paragraph[at] : blank(paragraph.slice(at, end));

    masked += taken;
    at += taken.length;
  }

  return masked;
}

/** Where a code span opened by `length` backticks ends: after the next run of exactly that length. */
function closingRun(text, from, length) {
  for (const found of text.slice(from).matchAll(/`+/g)) {
    if (found[0].length === length) {
      return from + found.index + length;
    }
  }

  return -1;
}

/** The inline links of a masked text, each with where its destination sits: `[text](dest)`, `[text](<dest>)`, either with a title, and images. */
export function links(masked) {
  return [...masked.matchAll(/\]\(/g)]
    .filter(({ index }) => masked[index - 1] !== "\\")
    .map(({ index }) => destinationAt(masked, index))
    .filter(Boolean);
}

function destinationAt(masked, bracket) {
  const start =
    bracket + 2 + /^[ \t]*/.exec(masked.slice(bracket + 2))[0].length;
  const angled = masked[start] === "<";
  const end = angled ? angledEnd(masked, start) : bareEnd(masked, start);
  const from = angled ? start + 1 : start;

  if (end <= from || !TITLE.test(masked.slice(angled ? end + 1 : end))) {
    return null;
  }

  return {
    from,
    to: end,
    target: masked.slice(from, end),
    image: isImage(masked, bracket),
  };
}

/** Where a destination in angle brackets ends: at its `>`, which must come before the line does. */
function angledEnd(masked, start) {
  const end = masked.slice(start).search(/[>\n]/);

  return end > 0 && masked[start + end] === ">" ? start + end : -1;
}

/** Where a destination without angle brackets ends: at a space, or at the parenthesis that closes the link. */
function bareEnd(masked, start) {
  let depth = 0;

  for (let at = start; at < masked.length; at += 1) {
    const char = masked[at];

    depth += char === "(" ? 1 : 0;

    if (/\s/.test(char) || (char === ")" && depth === 0)) {
      return at;
    }
    depth -= char === ")" ? 1 : 0;
  }

  return -1;
}

/** True when the bracket this `](` closes was opened by `![`, looking back no further than the paragraph. */
function isImage(masked, bracket) {
  let depth = 0;

  for (let at = bracket; at >= 0 && !masked.startsWith("\n\n", at); at -= 1) {
    depth += { "]": 1, "[": -1 }[masked[at]] ?? 0;

    if (depth === 0) {
      return masked[at - 1] === "!";
    }
  }

  return false;
}

/** True for a destination that names a scheme or a host, which is left as it is. */
export function absolute(target) {
  return ABSOLUTE.test(target);
}

/** How far a line is indented, a tab counting as four. */
function indent(line) {
  return /^[ \t]*/.exec(line)[0].replaceAll("\t", "    ").length;
}

/** The number of the line a place in the text is on. */
function lineOf(text, at) {
  return text.slice(0, at).split("\n").length;
}

/**
 * The constructs of a guide the generator does not read, as `{ n, reason }`
 * in the order of the lines: it stops on these and names the line, where
 * reading on would get a heading or a link wrong without a sign.
 */
export function unreadable(markdown) {
  const masked = withoutCode(markdown);
  const maskedLines = masked.split("\n");
  let previous = "";
  let inList = false;

  const byLine = lines(markdown).flatMap(({ line, n, code, inside }) => {
    const reasons = code
      ? []
      : reasonsFor({ line, masked: maskedLines[n - 1], previous, inList });

    // The fence that opens a block stands where a paragraph would, so one at the margin ends a list; what is inside the block does not.
    inList = inside || line.trim() === "" ? inList : listAfter(line, inList);
    previous = code ? "" : line;

    return reasons.map((reason) => ({ n, reason }));
  });
  const images = links(masked)
    .filter(({ image, target }) => image && !absolute(target))
    .map(({ from }) => ({
      n: lineOf(masked, from),
      reason:
        "an image with a relative address: the site does not carry the guides' images",
    }));

  return [...byLine, ...images].sort((a, b) => a.n - b.n);
}

/** Whether the lines after this one are inside a list: a list item opens one, and a line that starts at the margin and is no item ends it. */
function listAfter(line, inList) {
  if (LIST_ITEM.test(line)) {
    return true;
  }

  return indent(line) === 0 ? false : inList;
}

function reasonsFor({ line, masked, previous, inList }) {
  const afterBlank = previous.trim() === "";
  const checks = [
    [
      UNDERLINE.test(line) && !afterBlank && !NOT_A_PARAGRAPH.test(previous),
      "a heading underlined with = or -: write it with #",
    ],
    [
      indent(line) >= 4 && line.trim() !== "" && afterBlank && !inList,
      "a code block made by indenting: fence it with ```",
    ],
    [masked.includes("<!--"), "an HTML comment"],
    [
      DEFINITION.test(line),
      "a link defined by reference: write the link inline",
    ],
  ];

  return checks.filter(([found]) => found).map(([, reason]) => reason);
}
