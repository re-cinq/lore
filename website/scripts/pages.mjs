// Turns the guides under docs/ and deploy/install/ into pages of the site. The
// guides stay the one source: a page here is the guide's text with a title
// block in front and its links pointed at the site.
import { posix } from "node:path";
import {
  absolute,
  heading,
  lines,
  links,
  unreadable,
  withoutCode,
} from "./markdown.mjs";

/** The site is served under the public repository's name. */
export const BASE = "/lore";

/** Where a link to a file that is no page of the site goes: the public repository. */
export const PUBLIC_FILES = "https://github.com/re-cinq/lore/blob/main/";

const UPGRADE = "## Upgrade to the GitHub-decides-access release";

const UPGRADE_INTRO = [
  "Every upgrade is one `helm upgrade --install` of the `lore-install` chart with your values file.",
  `The command is on your cluster's page: [GKE](${BASE}/install/gke/#upgrade), [AKS](${BASE}/install/aks/#upgrade) or [one machine](${BASE}/install/local/#upgrade).`,
  "An upgrade keeps every Secret and both databases.",
  "",
  `Coming from release 1.3.0, follow [Upgrade from 1.3.0 to 2.3.0](${BASE}/upgrade/from-1-3-0-to-2-3-0/), with Argo CD or with Helm.`,
  `Coming from release 2.4.1, follow [Upgrade from 2.4.1 to 2.6.0](${BASE}/upgrade/from-2-4-1-to-2-6-0/).`,
  "The sections below are the reference for an upgrade from a release before 2.0.0, and for going back to one.",
  `To add further GitHub organizations with an upgrade, read [Upgrade, checks and troubleshooting](${BASE}/organizations/checks/).`,
  `With Argo CD nobody runs that command: read [How Argo CD deploys Lore](${BASE}/argo-cd/how-it-works/), and [The published chart with Argo CD](${BASE}/argo-cd/published-chart/#upgrade) for the published chart.`,
].join("\n");

const ORGANIZATIONS_NOTE = `One install can serve several GitHub organizations, from release 2.1.0: read [One install for several organizations](${BASE}/organizations/overview/).`;

const INSTALL_INTRO = `These pages install Lore with Helm. If Argo CD deploys your cluster, read [Applying your own values file](${BASE}/argo-cd/your-values/) first: it says which chart to deploy and what to set for it. If Flux does, read [Install Lore with Flux](${BASE}/install/flux/) beside your cluster's page.`;

/** One entry per page: the guide it is made from, the part of the guide it takes, and where it lands. */
export const PAGES = [
  {
    source: "docs/install/README.md",
    until: UPGRADE,
    out: "install/index.md",
    route: "/install/",
    order: 1,
    label: "Pick your case",
    intro: INSTALL_INTRO,
    description:
      "What a Lore install consists of, the words these pages use, and the page for your cluster.",
  },
  {
    source: "docs/install/gke.md",
    out: "install/gke.md",
    route: "/install/gke/",
    order: 2,
    label: "Google GKE",
    description:
      "Install Lore on Google GKE with Helm, step by step, then verify, upgrade and remove it.",
  },
  {
    source: "docs/install/aks.md",
    out: "install/aks.md",
    route: "/install/aks/",
    order: 3,
    label: "Azure AKS",
    description:
      "Install Lore on Azure AKS with Helm, step by step, then verify, upgrade and remove it.",
  },
  {
    source: "docs/install/local.md",
    out: "install/local.md",
    route: "/install/local/",
    order: 4,
    label: "One machine with kind",
    description:
      "The smallest install, on one machine with kind: GitHub, one model key and nothing else.",
  },
  {
    source: "docs/install/flux.md",
    out: "install/flux.md",
    route: "/install/flux/",
    order: 5,
    label: "With Flux",
    description:
      "Install Lore with Flux: a HelmRepository and two HelmRelease objects in place of the Helm commands, then upgrade and remove it.",
  },
  {
    source: "docs/github-setup.md",
    out: "install/github-app.md",
    route: "/install/github-app/",
    order: 6,
    label: "GitHub App setup",
    intro: ORGANIZATIONS_NOTE,
    description:
      "Create the GitHub App Lore acts through, its permissions, and where each of its values goes.",
  },
  {
    source: "deploy/install/README.md",
    out: "install/chart-values.md",
    route: "/install/chart-values/",
    order: 7,
    title: "The install chart: namespaces and Secrets",
    label: "Namespaces and Secrets",
    description:
      "The lore-install chart: namespace safety on upgrade, and the table of Secrets you set as values or create yourself.",
  },
  {
    source: "docs/install/upgrades.md",
    out: "upgrade/index.md",
    route: "/upgrade/",
    order: 1,
    label: "Upgrades",
    description:
      "One page for each upgrade that needs more than the upgrade command, and what holds for every upgrade.",
  },
  {
    source: "docs/install/releases.md",
    out: "upgrade/releases.md",
    route: "/upgrade/releases/",
    order: 2,
    label: "What each release brings",
    description:
      "What changed in each release, in plain words, and who the change is for.",
  },
  {
    source: "docs/install/upgrade-1.3.0-to-2.3.0.md",
    out: "upgrade/from-1-3-0-to-2-3-0.md",
    route: "/upgrade/from-1-3-0-to-2-3-0/",
    order: 3,
    label: "From 1.3.0 to 2.3.0",
    description:
      "The upgrade from release 1.3.0 to 2.3.0, with Argo CD or with Helm: prerequisites, new Secrets, the procedure, verification and rollback.",
  },
  {
    source: "docs/install/upgrade-2.4.1-to-2.6.0.md",
    out: "upgrade/from-2-4-1-to-2-6-0.md",
    route: "/upgrade/from-2-4-1-to-2-6-0/",
    order: 4,
    label: "From 2.4.1 to 2.6.0",
    description:
      "The upgrade from release 2.4.1 to 2.6.0, with Argo CD or with Helm: what changes for your teams, prerequisites, the procedure, verification and going back.",
  },
  {
    source: "docs/install/README.md",
    from: UPGRADE,
    out: "upgrade/helm.md",
    route: "/upgrade/helm/",
    order: 5,
    title: "Upgrade with Helm",
    label: "Reference: upgrade and rollback",
    intro: UPGRADE_INTRO,
    description:
      "The order to upgrade in, what the upgrade runs by itself, withdrawing the shared token, and rolling back.",
  },
];

/** Where the guide's own title is: its first level-one heading outside code; -1 when it has none. */
function titleLine(markdown) {
  return lines(markdown).findIndex(
    ({ line, code }) => !code && heading(line)?.level === 1,
  );
}

/** The guide's own title: its first level-one heading. */
export function titleOf(markdown) {
  const at = titleLine(markdown);

  return at < 0 ? "" : heading(markdown.split("\n")[at]).text;
}

/** Where a heading line stands outside code, by its exact text. */
function headingLine(markdown, wanted) {
  return lines(markdown).findIndex(
    ({ line, code }) => !code && line === wanted,
  );
}

/** The part of a guide a page takes: from one heading (kept) up to another (left out), without the guide's title line. */
export function partOf(markdown, { from, until } = {}) {
  const all = markdown.split("\n");
  const start = from ? headingLine(markdown, from) : 0;
  const end = until ? headingLine(markdown, until) : all.length;

  if (start < 0 || end < 0) {
    throw new Error(`heading not found: ${start < 0 ? from : until}`);
  }

  const title = titleLine(markdown);
  const kept = all.filter((_, at) => at >= start && at < end && at !== title);

  return kept.join("\n").trim();
}

/**
 * The anchors GitHub and the site give the headings of a text: lower case,
 * punctuation dropped, spaces as hyphens, a repeated heading numbered. Written
 * out here so the pages can be made with no package installed; the site's own
 * link check, at build, is what proves every anchor.
 */
export function anchorsOf(markdown) {
  const seen = new Map();

  return new Set(
    lines(markdown)
      .filter(({ line, code }) => !code && heading(line))
      .map(({ line }) => numbered(seen, slug(heading(line).text))),
  );
}

function slug(heading) {
  return plainHeading(heading)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_ -]/gu, "")
    .replace(/ /g, "-");
}

function numbered(seen, anchor) {
  const count = seen.get(anchor) ?? 0;

  seen.set(anchor, count + 1);

  return count === 0 ? anchor : `${anchor}-${count}`;
}

/** A heading with each link replaced by its text; code marks go with the punctuation in `slug`. */
function plainHeading(text) {
  return text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
}

/**
 * Answers where a link to a repository file goes. A guide that became a page
 * gets the page's address; a guide split over two pages gets the page that
 * holds the anchor; any other file gets its address in the public repository.
 */
export function linkResolver(pages, parts) {
  return (path, anchor) => {
    const candidates = pages.filter((page) => page.source === path);
    const holder = candidates.find((page) => parts.get(page.out).has(anchor));
    const page = holder ?? candidates[0];
    const hash = anchor ? `#${anchor}` : "";

    return page
      ? `${BASE}${page.route}${hash}`
      : `${PUBLIC_FILES}${path}${hash}`;
  };
}

/** Points every relative link of a guide at the site or the public repository, from the last to the first so the places of the earlier ones hold; a link that already names a host is left alone, and so is everything inside code. */
export function rewriteLinks(markdown, source, resolve) {
  return links(withoutCode(markdown)).reduceRight(
    (text, { from, to, target }) =>
      text.slice(0, from) + moved(target, source, resolve) + text.slice(to),
    markdown,
  );
}

function moved(target, source, resolve) {
  if (absolute(target)) {
    return target;
  }

  const [path, anchor = ""] = target.split("#");
  const file = path
    ? posix.normalize(posix.join(posix.dirname(source), path))
    : source;

  return resolve(file, anchor);
}

/** The title block the site reads in front of every page. */
function frontmatter(page, title) {
  const sidebar = page.label
    ? `sidebar:\n  order: ${page.order}\n  label: ${JSON.stringify(page.label)}`
    : `sidebar:\n  order: ${page.order}`;

  return [
    "---",
    `title: ${JSON.stringify(page.title ?? title)}`,
    `description: ${JSON.stringify(page.description)}`,
    sidebar,
    "---",
  ].join("\n");
}

/** Every page as `{ out, text }`, from the guides' texts by repository path. */
export function buildPages(pages, guides) {
  refuseUnreadable(guides);

  const bodies = new Map(
    pages.map((page) => [page.out, partOf(guides.get(page.source), page)]),
  );
  const anchors = new Map(
    [...bodies].map(([out, body]) => [out, anchorsOf(body)]),
  );
  const resolve = linkResolver(pages, anchors);

  return pages.map((page) => {
    const body = rewriteLinks(bodies.get(page.out), page.source, resolve);
    const intro = page.intro ? `${page.intro}\n\n` : "";
    const head = frontmatter(page, titleOf(guides.get(page.source)));

    return { out: page.out, text: `${head}\n\n${intro}${body}\n` };
  });
}

/** Stops on a guide that uses Markdown the generator does not read, naming each file and line (see `unreadable`). */
function refuseUnreadable(guides) {
  const found = [...guides].flatMap(([source, text]) =>
    unreadable(text).map(({ n, reason }) => `${source}:${n}: ${reason}`),
  );

  if (found.length > 0) {
    throw new Error(
      `the guides use Markdown the pages cannot be made from:\n${found.join("\n")}`,
    );
  }
}

/** Names that belong to the private side and must never reach a public page. Host and repository names are the same name in any letter case, so the scan ignores case. */
const PRIVATE = [
  /gcp\.re-cinq\.com/i,
  /internal-cluster/i,
  /re-cinq-internal/i,
  /lore-security/i,
];

/** The private names a page's text carries; a build with any stops. */
export function privateNamesIn(text) {
  return PRIVATE.filter((name) => name.test(text)).map((name) => name.source);
}
