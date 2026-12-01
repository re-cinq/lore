import { test } from "node:test";
import assert from "node:assert/strict";
import { heading, lines, links, unreadable, withoutCode } from "./markdown.mjs";

/** Which lines of a text are code, as one letter each: c for code, p for prose. */
function codeMap(...text) {
  return lines(text.join("\n"))
    .map(({ code }) => (code ? "c" : "p"))
    .join("");
}

/** The destinations of a text's links, an image's led by `!`. */
function destinations(text) {
  return links(withoutCode(text)).map(
    ({ target, image }) => `${image ? "!" : ""}${target}`,
  );
}

/** What a text is refused for, as `line: first words of the reason`. */
function refusals(...text) {
  return unreadable(text.join("\n")).map(
    ({ n, reason }) => `${n}: ${reason.split(":")[0]}`,
  );
}

test("a fenced block is closed only by a fence of its own mark: a tilde line inside backticks is code, and the reverse", () => {
  assert.deepEqual(
    [
      codeMap("```", "~~~", "## in", "```", "## out"),
      codeMap("~~~", "```", "## in", "~~~", "## out"),
    ],
    ["ccccp", "ccccp"],
  );
});

test("a fenced block is closed only by a fence at least as long as the one that opened it", () => {
  assert.deepEqual(
    [
      codeMap("````", "```", "## in", "````", "## out"),
      codeMap("```", "`````", "## out"),
    ],
    ["ccccp", "ccp"],
  );
});

test("a fenced block with no closing fence runs to the end", () => {
  assert.equal(codeMap("text", "```", "## in", "more"), "pccc");
});

test("a fence may be up to three spaces in, to open and to close, and four spaces in is no fence", () => {
  assert.deepEqual(
    [
      codeMap("   ```", "## in", "  ```", "## out"),
      codeMap("    ```", "## out"),
      codeMap("```", "    ```", "## still in"),
      codeMap("``", "## out"),
    ],
    ["cccp", "pp", "ccc", "pp"],
  );
});

test("an opening fence may name a language, a closing fence carries nothing, and a backtick fence has no backtick after it", () => {
  assert.deepEqual(
    [
      codeMap("```bash", "## in", "``` js", "## still in", "```  ", "## out"),
      codeMap("``` a`b", "## out"),
      codeMap("~~~ a`b", "## in"),
    ],
    ["cccccp", "pp", "cc"],
  );
});

test("reads an ATX heading up to three spaces in, with its closing hashes dropped, and nothing else as one", () => {
  assert.deepEqual(
    [
      "# Title",
      "   ## Indented",
      "## Closed ##",
      "## C#",
      "###\tTabbed",
      "#",
      "    # Too far in",
      "#5 bolt",
      "####### Seven",
    ].map(heading),
    [
      { level: 1, text: "Title" },
      { level: 2, text: "Indented" },
      { level: 2, text: "Closed" },
      { level: 2, text: "C#" },
      { level: 3, text: "Tabbed" },
      { level: 1, text: "" },
      null,
      null,
      null,
    ],
  );
});

test("blanks inline code and fenced code and keeps every place: a span over a line break, none over a blank line, a lone backtick as text", () => {
  const text = [
    "a `b](c)` d ``e ` f`` g",
    "h `i",
    "j` k",
    "",
    "l `m",
    "",
    "n` o",
    "```",
    "p",
    "```",
    "``q` r`",
  ].join("\n");

  assert.equal(
    withoutCode(text).replaceAll("\0", "."),
    [
      "a ....... d ......... g",
      "h ..",
      ".. k",
      "",
      "l `m",
      "",
      "n` o",
      "...",
      ".",
      "...",
      "``q....",
    ].join("\n"),
  );
});

test("finds an inline link with a title, in angle brackets, with parentheses in it, and over a wrapped line", () => {
  assert.deepEqual(
    destinations(
      [
        "[a](one.md) [b](two.md \"Two\") [c](three.md '3') [d](four.md (4))",
        "[e](<five six.md>) [f](seven(8).md) [g wrapped",
        "over](nine.md) [h]( ten.md )",
      ].join("\n"),
    ),
    [
      "one.md",
      "two.md",
      "three.md",
      "four.md",
      "five six.md",
      "seven(8).md",
      "nine.md",
      "ten.md",
    ],
  );
});

test("takes no link from code, from an escaped bracket, from an empty or unclosed destination, or from brackets that end with the line", () => {
  assert.deepEqual(
    destinations(
      [
        "`[a](in-code.md)` \\[b\\](escaped.md) [c]() [d](unclosed.md",
        "[e](<angle",
        "broken>) [f](two words.md) [real](kept.md)",
        "```",
        "[g](fenced.md)",
        "```",
      ].join("\n"),
    ),
    ["kept.md"],
  );
});

test("tells an image from a link, the image inside a link too, and looks no further back than the paragraph", () => {
  assert.deepEqual(
    destinations(
      [
        "![a](one.png) [b](two.md) [![c](three.png)](four.md)",
        "![d wrapped",
        "over](five.png)",
        "",
        "![",
        "",
        "e](six.md)",
      ].join("\n"),
    ),
    ["!one.png", "two.md", "!three.png", "four.md", "!five.png", "six.md"],
  );
});

test("refuses a heading underlined with = or -, and takes a rule after a blank line, a list item, a table, a heading or code for a rule", () => {
  assert.deepEqual(
    refusals(
      "Title",
      "=====",
      "",
      "Section",
      "---",
      "",
      "---",
      "- item",
      "---",
      "| a | b |",
      "---",
      "## Heading",
      "---",
      "```",
      "```",
      "---",
    ),
    [
      "2: a heading underlined with = or -",
      "5: a heading underlined with = or -",
    ],
  );
});

test("refuses a code block made by indenting, by spaces or a tab, also right after a fenced block, and not what is indented under a list item", () => {
  assert.deepEqual(
    refusals(
      "Text.",
      "",
      "    code",
      "",
      "\tcode",
      "",
      "1. item",
      "",
      "    under the item",
      "",
      "   still the item",
      "",
      "      and deeper",
      "",
      "Margin.",
      "    a wrapped line, no code",
      "```",
      "```",
      "    code",
    ),
    [
      "3: a code block made by indenting",
      "5: a code block made by indenting",
      "19: a code block made by indenting",
    ],
  );
});

test("refuses an HTML comment, a link defined by reference and an image with a relative address, each by its line, and none of them inside code", () => {
  assert.deepEqual(
    refusals(
      "Text <!-- hidden --> and `<!-- shown -->`.",
      "[ref]: target.md",
      "![local](shot.png) ![remote](https://example.com/shot.png)",
      "```",
      "<!-- in code -->",
      "[ref]: target.md",
      "![local](shot.png)",
      "```",
      "Wrapped ![local",
      "image](other.png).",
    ),
    [
      "1: an HTML comment",
      "2: a link defined by reference",
      "3: an image with a relative address",
      "10: an image with a relative address",
    ],
  );
});

test("gives the refusals in the order of the lines, and takes a comment written as inline code for text", () => {
  assert.deepEqual(
    refusals(
      "Only `<!-- in code -->` here.",
      "![first](shot.png)",
      "<!-- second -->",
    ),
    ["2: an image with a relative address", "3: an HTML comment"],
  );
});

test("a fenced block at the margin ends a list, and one indented under the item does not", () => {
  assert.deepEqual(
    [
      refusals("1. item", "", "```", "margin text", "```", "", "    code"),
      refusals(
        "1. item",
        "",
        "   ```",
        "margin text",
        "   ```",
        "",
        "    more",
      ),
    ],
    [["7: a code block made by indenting"], []],
  );
});
