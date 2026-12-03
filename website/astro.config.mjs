// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightLinksValidator from "starlight-links-validator";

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
      plugins: [starlightLinksValidator()],
      customCss: ["./src/styles/re-cinq-tokens.css", "./src/styles/custom.css"],
      sidebar: [
        {
          label: "Start here",
          items: [{ autogenerate: { directory: "start" } }],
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
          label: "Station services",
          items: [{ autogenerate: { directory: "station-services" } }],
        },
      ],
    }),
  ],
});
