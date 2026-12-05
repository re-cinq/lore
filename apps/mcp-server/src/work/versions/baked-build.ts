// Replaced with literals by the bundle build (apps/mcp-server/esbuild.mjs); in a tsc build and under vitest neither exists.
declare const __LORE_VERSION__: string | undefined;
declare const __LORE_COMMIT__: string | undefined;

/** The release and commit a bundled adapter was built from. */
export interface BakedBuild {
  version: string;
  commit: string;
}

export function bakedBuildOf(
  version: string | undefined,
  commit: string | undefined,
): BakedBuild | null {
  return version && commit ? { version, commit } : null;
}

/** Null for an adapter that is no bundle: the gateway image and a checkout's tsc build. */
export function bakedBuild(): BakedBuild | null {
  return bakedBuildOf(
    typeof __LORE_VERSION__ === "undefined" ? undefined : __LORE_VERSION__,
    typeof __LORE_COMMIT__ === "undefined" ? undefined : __LORE_COMMIT__,
  );
}
