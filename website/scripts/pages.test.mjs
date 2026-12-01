import { test } from "node:test";
import assert from "node:assert/strict";
import {
  anchorsOf,
  buildPages,
  linkResolver,
  partOf,
  privateNamesIn,
  rewriteLinks,
  titleOf,
} from "./pages.mjs";

const GUIDE = [
  "# Install Lore",
  "",
  "Pick [GKE](gke.md) or read [the chart](../../deploy/install/README.md#secrets).",
  "",
  "## Upgrade",
  "",
  "See [rollback](#roll-back) and [packs](../using-lore/packs.md#layout).",
  "",
  "```bash",
  "# not a heading, and [not a link](gke.md)",
  "```",
  "",
  "## Roll back",
  "",
  "Go back to [the start](README.md).",
].join("\n");

const PAGES = [
  {
    source: "docs/install/README.md",
    until: "## Upgrade",
    out: "install/index.md",
    route: "/install/",
    order: 1,
    description: "Install.",
  },
  {
    source: "docs/install/README.md",
    from: "## Upgrade",
    out: "upgrade/helm.md",
    route: "/upgrade/helm/",
    order: 1,
    title: "Upgrade with Helm",
    intro: "One command.",
    description: "Upgrade.",
  },
  {
    source: "docs/install/gke.md",
    out: "install/gke.md",
    route: "/install/gke/",
    order: 2,
    description: "GKE.",
  },
];

const GUIDES = new Map([
  ["docs/install/README.md", GUIDE],
  ["docs/install/gke.md", "# Install Lore on Google GKE\n\nSteps."],
]);

function page(out) {
  return buildPages(PAGES, GUIDES).find((built) => built.out === out).text;
}

test("takes a guide's title from its first level-one heading", () => {
  assert.equal(titleOf(GUIDE), "Install Lore");
});

test("takes the part before a heading without the guide's title line, and the part from a heading with it", () => {
  assert.deepEqual(
    [
      partOf(GUIDE, { until: "## Upgrade" }).split("\n")[0],
      partOf(GUIDE, { from: "## Upgrade" }).split("\n")[0],
    ],
    [
      "Pick [GKE](gke.md) or read [the chart](../../deploy/install/README.md#secrets).",
      "## Upgrade",
    ],
  );
});

test("refuses a part whose heading the guide no longer has", () => {
  assert.throws(
    () => partOf(GUIDE, { from: "## Gone" }),
    /heading not found: ## Gone/,
  );
});

test("refuses a part whose until heading the guide no longer has, naming it", () => {
  assert.throws(
    () => partOf(GUIDE, { until: "## Gone too" }),
    /heading not found: ## Gone too/,
  );
});

test("names the anchors of headings, and of none inside a code block", () => {
  assert.deepEqual(
    [...anchorsOf(GUIDE)],
    ["install-lore", "upgrade", "roll-back"],
  );
});

test("points a link to another guide at its page, and a link to any other file at the public repository", () => {
  const resolve = linkResolver(
    PAGES,
    new Map(PAGES.map((p) => [p.out, new Set()])),
  );

  assert.equal(
    rewriteLinks(
      "[a](gke.md) [b](../../deploy/install/README.md#secrets) [c](https://example.com/x.md)",
      "docs/install/README.md",
      resolve,
    ),
    "[a](/lore/install/gke/) [b](https://github.com/re-cinq/lore/blob/main/deploy/install/README.md#secrets) [c](https://example.com/x.md)",
  );
});

test("sends a link into a guide split over two pages to the page that holds the anchor", () => {
  assert.match(
    page("upgrade/helm.md"),
    /\[rollback\]\(\/lore\/upgrade\/helm\/#roll-back\)[\s\S]*\[the start\]\(\/lore\/install\/\)/,
  );
});

test("leaves a link inside a code block as it is", () => {
  assert.match(page("upgrade/helm.md"), /\[not a link\]\(gke\.md\)/);
});

test("puts the title block and the page's own introduction in front of the guide's text", () => {
  assert.equal(
    page("upgrade/helm.md").split("\n").slice(0, 9).join("\n"),
    [
      "---",
      'title: "Upgrade with Helm"',
      'description: "Upgrade."',
      "sidebar:",
      "  order: 1",
      "---",
      "",
      "One command.",
      "",
    ].join("\n"),
  );
});

test("writes the sidebar label into the title block of a page that has one, and no label line for a page without", () => {
  const [labelled, plain] = buildPages(
    [{ ...PAGES[2], label: "Google GKE" }, PAGES[0]],
    GUIDES,
  ).map((built) => built.text.split("---")[1]);

  assert.deepEqual(
    [
      /\nsidebar:\n  order: 2\n  label: "Google GKE"\n$/.test(labelled),
      plain.includes("label:"),
    ],
    [true, false],
  );
});

test("names a private name whatever its letter case", () => {
  assert.deepEqual(
    privateNamesIn(
      "see Lore.GCP.Re-Cinq.com on Internal-Cluster, repository Lore-Security",
    ),
    ["gcp\\.re-cinq\\.com", "internal-cluster", "lore-security"],
  );
});

test("names the private names a page carries, and none on a clean page", () => {
  assert.deepEqual(
    [
      privateNamesIn("see lore.gcp.re-cinq.com on internal-cluster"),
      privateNamesIn("see lore.example.com"),
    ],
    [["gcp\\.re-cinq\\.com", "internal-cluster"], []],
  );
});

test("takes no heading inside a code block for the title, and answers an empty title for a guide with none", () => {
  assert.deepEqual(
    [
      titleOf("```bash\n# a comment\n```\n\n#   The real title  \n"),
      titleOf("Text with no heading."),
    ],
    ["The real title", ""],
  );
});

test("makes a heading's anchor as GitHub does: lower case, punctuation and code marks dropped, a link's text kept, closing hashes ignored, any level", () => {
  const headings = [
    "## 2. Install the databases",
    "### Option 1: the `values` file",
    "## See [the guide](gke.md) first",
    "## Closed ##",
    "###### Deep down",
  ].join("\n\n");

  assert.deepEqual(
    [...anchorsOf(headings)],
    [
      "2-install-the-databases",
      "option-1-the-values-file",
      "see-the-guide-first",
      "closed",
      "deep-down",
    ],
  );
});

test("numbers the anchor of a repeated heading, as GitHub does", () => {
  assert.deepEqual(
    [...anchorsOf("# Guide\n\n## Same\n\ntext\n\n## Same\n\n## Same\n")],
    ["guide", "same", "same-1", "same-2"],
  );
});

test("takes a block fenced with tildes for code too", () => {
  assert.deepEqual(
    [...anchorsOf("~~~\n## not a heading\n~~~\n\n## Real\n")],
    ["real"],
  );
});

test("leaves a link that names a scheme or a host alone, whatever its letter case", () => {
  const links =
    "[a](mailto:team@example.com) [b](//example.com/x.md) [c](HTTPS://EXAMPLE.COM/x.md)";

  assert.equal(
    rewriteLinks(links, "docs/install/README.md", () => "/moved/"),
    links,
  );
});

test("gives a page with no title of its own the guide's title, its own order, no introduction, and one newline at the end", () => {
  const text = page("install/gke.md");

  assert.equal(
    text,
    [
      "---",
      'title: "Install Lore on Google GKE"',
      'description: "GKE."',
      "sidebar:",
      "  order: 2",
      "---",
      "",
      "Steps.",
      "",
    ].join("\n"),
  );
});

test("names each private name on its own", () => {
  assert.deepEqual(
    [
      "lore.gcp.re-cinq.com",
      "internal-cluster",
      "re-cinq-internal",
      "lore-security",
    ].map((name) => privateNamesIn(`see ${name} here`)),
    [
      ["gcp\\.re-cinq\\.com"],
      ["internal-cluster"],
      ["re-cinq-internal"],
      ["lore-security"],
    ],
  );
});
