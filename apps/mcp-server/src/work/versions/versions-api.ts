import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { bakedBuild, type BakedBuild } from "./baked-build.js";
import {
  proxyGetApi,
  type ProxyResult,
} from "@re-cinq/lore-server-core/proxy.js";

/** SHA a checkout install was built from, written by lore-update.sh / install.sh; a bundle carries its own and never reads it. */
export const BUILD_MARKER = join(homedir(), ".lore", "mcp-build-head");

export function fetchVersions(): Promise<ProxyResult> {
  return proxyGetApi("/api/versions");
}

/** The deployed build lore_update installs, or null when lore-api cannot be asked. */
export async function latestBuild(): Promise<string | null> {
  const proxied = await fetchVersions();

  return proxied.ok
    ? ((JSON.parse(proxied.body) as { latest?: { build?: string } }).latest
        ?.build ?? null)
    : null;
}

/** The commit this laptop adapter was built from: the one baked into a bundle, else the marker of a checkout install; null on the gateway. */
export async function adapterBuild(
  baked: BakedBuild | null = bakedBuild(),
  marker: string = BUILD_MARKER,
): Promise<string | null> {
  return (
    baked?.commit ??
    ((await readFile(marker, "utf8").catch(() => "")).trim() || null)
  );
}
