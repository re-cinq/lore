import type { NextConfig } from "next";

import path from "node:path";
import { planningPackageVersions } from "./src/lib/build-packages";
import { SECURITY_HEADERS } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  output: "standalone",
  // Baked in at build: the standalone image has no node_modules manifests to read at run time.
  env: {
    LORE_UI_PACKAGES: JSON.stringify(planningPackageVersions(process.cwd())),
  },
  // Next 16 type-checks tests during build; they reach into libs/**, which the image and web-ui-build CI job lack.
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // Sass can't see the "@/" TS alias; src/ on the load path lets `@use "styles/tokens"` skip the ../ hops. Turbopack reads the modern API's loadPaths, not the legacy includePaths.
  sassOptions: { loadPaths: [path.join(process.cwd(), "src")] },
  serverExternalPackages: [
    "@google-cloud/storage",
    "octokit",
    "@octokit/auth-app",
  ],
  // The middleware answers a trailing "/" and the legacy routes instead (src/middleware.ts): Next sends its own redirects without the headers below.
  skipTrailingSlashRedirect: true,
  headers: async () => [{ source: "/:path*", headers: SECURITY_HEADERS }],
};

export default nextConfig;
