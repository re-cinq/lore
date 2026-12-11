// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightLinksValidator from "starlight-links-validator";
import starlightTypeDoc, { typeDocSidebarGroup } from "starlight-typedoc";
import { sdkEntryPoints } from "./scripts/sdk-reference.mjs";

// https://astro.build/config
export default defineConfig({
  // The site is the GitHub Pages project site of the public repository, served
  // under its name, so assets and links must be prefixed with `base` or they
  // resolve to the domain root and 404.
  site: "https://re-cinq.github.io",
  base: "/lore",
  // The earlier addresses of the upgrade guide, kept working. A redirect's target
  // is not prefixed with `base`, so it is spelled out.
  redirects: {
    "/upgrade/from-1-3-0-to-2-1-0/": "/lore/upgrade/from-1-3-0-to-2-3-0/",
    "/upgrade/from-1-3-0-to-2-2-0/": "/lore/upgrade/from-1-3-0-to-2-3-0/",
  },
  integrations: [
    starlight({
      title: "Lore",
      description:
        "A software factory on your own cluster. Tickets and plans go in, reviewed pull requests come out.",
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/re-cinq/lore",
        },
      ],
      plugins: [
        starlightLinksValidator(),
        // The reference of @re-cinq/lore-sdk, written from the package's own
        // types on every build (specs/lore-sdk FR-035). The pages are
        // git-ignored: the source is libs/sdk/src.
        starlightTypeDoc({
          entryPoints: sdkEntryPoints(),
          tsconfig: "./tsconfig.reference.json",
          output: "sdk/reference",
          // With a readme the plugin also writes each module's own index page,
          // which the first page links to.
          typeDoc: { readme: "./sdk-reference.md" },
          sidebar: { label: "Reference", collapsed: true },
        }),
      ],
      customCss: ["./src/styles/re-cinq-tokens.css", "./src/styles/custom.css"],
      sidebar: [
        {
          label: "Start here",
          items: [{ autogenerate: { directory: "start" } }],
        },
        {
          label: "Use Lore",
          items: [{ autogenerate: { directory: "use" } }],
        },
        {
          label: "Install",
          items: [{ autogenerate: { directory: "install" } }],
        },
        {
          label: "Upgrades",
          items: [{ autogenerate: { directory: "upgrade" } }],
        },
        {
          label: "Argo CD",
          items: [{ autogenerate: { directory: "argo-cd" } }],
        },
        {
          label: "Several organizations",
          items: [{ autogenerate: { directory: "organizations" } }],
        },
        {
          label: "Run Lore",
          items: [{ autogenerate: { directory: "run" } }],
        },
        {
          label: "Packs",
          items: [{ autogenerate: { directory: "packs" } }],
        },
        {
          label: "Repository packs",
          items: [{ autogenerate: { directory: "repository-packs" } }],
        },
        {
          label: "Station services",
          items: [{ autogenerate: { directory: "station-services" } }],
        },
        {
          label: "SDK",
          items: [
            "sdk/install",
            "sdk/context",
            "sdk/memory",
            "sdk/runs",
            "sdk/loops",
            "sdk/plans-and-tickets",
            "sdk/issues",
            "sdk/git",
            "sdk/errors",
            "sdk/versioning",
            "sdk/testing",
            typeDocSidebarGroup,
          ],
        },
        {
          label: "Contribute to Lore",
          items: [{ autogenerate: { directory: "contribute" } }],
        },
      ],
    }),
  ],
});
