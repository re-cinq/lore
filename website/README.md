# The documentation site

The public documentation of Lore, built with Astro Starlight in the same layout and look as the floor's site.

Every path on this page is written from the root of the repository.

## Where the pages come from

Every page is a file under `website/src/content/docs/`. Some are written there by hand, and some are made from the repository's guides on every build.

| In `website/src/content/docs/` | Where its pages come from |
| --- | --- |
| `index.mdx` | Written by hand: the landing page. |
| `start/` | Written by hand. |
| `argo-cd/` | Written by hand. |
| `organizations/` | Written by hand. |
| `station-services/` | Written by hand. |
| `install/` | Generated from `docs/install/`, `docs/github-setup.md` and `deploy/install/README.md`. |
| `upgrade/` | Generated from `docs/install/upgrades.md`, `docs/install/upgrade-1.3.0-to-2.3.0.md`, and the upgrade and rollback sections of `docs/install/README.md`. |

- **A generated page is never edited.** `website/scripts/generate-pages.mjs` writes it: it adds a title block, points the guide's relative links at the site, and sends a link to any other file to the public repository. The two generated folders are git-ignored. To change such a page, edit the guide.
- **`website/scripts/pages.mjs` lists which guide becomes which page.** A guide that is split over two pages is split at a heading named there. Renaming that heading in the guide fails the `docs-site` check of a pull request, which `scripts/ci/run-quick-checks.sh` runs.
- **`website/scripts/markdown.mjs` reads the guides' Markdown** by the CommonMark rules for what the pages are made from: fenced code blocks, headings written with `#`, inline code and inline links. The build stops, naming the guide and the line, on a guide that uses what it does not read: a heading underlined with `=` or `-`, a code block made by indenting, an HTML comment, a link defined by reference, or an image with a relative address.
- **A hand-written page states facts about the repository,** such as the jobs of a workflow or the message of a refusal. `scripts/ci/docs-site.test.mjs` holds some of those statements to the files they describe, and this page's paths to the files that exist.

Everything on the site is public. The build stops when a page carries a private host or repository name (`privateNamesIn` in `website/scripts/pages.mjs`).

## Preview it

```bash
npm ci --prefix website
npm run dev --prefix website      # http://localhost:4321/lore/
npm run build --prefix website    # writes website/dist and checks every link
```

Link between pages with absolute paths that include the base, such as `/lore/install/gke/`, because the link check accepts that form.

## How it is published

`.github/workflows/docs.yml` builds the site and deploys it to GitHub Pages. Its jobs run only where the Actions variable `LORE_MIRROR` is `true`, which is the public repository (ADR-055). In the private repository they are skipped.

It runs on a push to `main` that changes the site or one of the guides, and by hand from the Actions tab.

GitHub Pages is switched on for the public repository, with the source **GitHub Actions** (**Settings → Pages → Build and deployment**). The site is served at `https://re-cinq.github.io/lore/`, the address `website/astro.config.mjs` is written for.
