import { test } from "node:test";
import assert from "node:assert/strict";
import {
  anchorsOf,
  buildPages,
  partOf,
  rewriteLinks,
  titleOf,
} from "./pages.mjs";

const SOURCE = "docs/install/README.md";
const moved = (path, anchor) => `/moved/${path}${anchor ? `#${anchor}` : ""}`;

function rewritten(...text) {
  return rewriteLinks(text.join("\n"), SOURCE, moved).split("\n");
}

test("rewrites a link's destination and keeps its title, its angle brackets and everything around it", () => {
  assert.deepEqual(
    rewritten(
      '[a](gke.md "GKE") and [b](<aks.md>), then [c](local.md#upgrade).',
      "A link [wrapped over",
      "two lines](gke.md) and an image ![d](https://example.com/d.png).",
    ),
    [
      '[a](/moved/docs/install/gke.md "GKE") and [b](</moved/docs/install/aks.md>), then [c](/moved/docs/install/local.md#upgrade).',
      "A link [wrapped over",
      "two lines](/moved/docs/install/gke.md) and an image ![d](https://example.com/d.png).",
    ],
  );
});

test("leaves a link alone inside inline code, inside a code span over two lines, and inside a block fenced by either mark", () => {
  const text = [
    "Write `[a](gke.md)` or `[b](aks.md)",
    "[c](local.md)` like that.",
    "~~~",
    "```",
    "[d](gke.md)",
    "~~~",
    "```",
    "[e](gke.md)",
    "```",
  ];

  assert.deepEqual(rewritten(...text), text);
});

const GUIDE = [
  "## A section before the title",
  "",
  "```bash",
  "# a comment, no title",
  "## Upgrade",
  "```",
  "",
  "# The title",
  "",
  "Intro.",
  "",
  "## Upgrade",
  "",
  "Steps.",
].join("\n");

test("takes the title, the split heading and the anchors from outside code, where a code block holds the same lines first", () => {
  assert.deepEqual(
    {
      title: titleOf(GUIDE),
      before: partOf(GUIDE, { until: "## Upgrade" }).split("\n"),
      from: partOf(GUIDE, { from: "## Upgrade" }),
      anchors: [...anchorsOf(GUIDE)],
    },
    {
      title: "The title",
      before: [
        "## A section before the title",
        "",
        "```bash",
        "# a comment, no title",
        "## Upgrade",
        "```",
        "",
        "",
        "Intro.",
      ],
      from: "## Upgrade\n\nSteps.",
      anchors: ["a-section-before-the-title", "the-title", "upgrade"],
    },
  );
});

test("refuses to make pages from a guide it cannot read, naming each file and line", () => {
  const pages = [
    { source: "docs/a.md", out: "a.md", route: "/a/", order: 1 },
    { source: "docs/b.md", out: "b.md", route: "/b/", order: 2 },
  ];
  const guides = new Map([
    ["docs/a.md", "# A\n\nTitle\n=====\n\n<!-- note -->\n"],
    ["docs/b.md", "# B\n\n[ref]: b.md\n"],
  ]);

  assert.throws(() => buildPages(pages, guides), {
    message: [
      "the guides use Markdown the pages cannot be made from:",
      "docs/a.md:4: a heading underlined with = or -: write it with #",
      "docs/a.md:6: an HTML comment",
      "docs/b.md:3: a link defined by reference: write the link inline",
    ].join("\n"),
  });
});
