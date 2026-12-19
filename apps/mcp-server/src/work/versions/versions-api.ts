import { bakedBuild, type BakedBuild } from "./baked-build.js";
import {
  proxyGetApi,
  type ProxyResult,
} from "@re-cinq/lore-server-core/proxy.js";

export function fetchVersions(): Promise<ProxyResult> {
  return proxyGetApi("/api/versions");
}

/** The commit this laptop adapter was built from, the one baked into a bundle; null on the gateway. */
export function adapterBuild(
  baked: BakedBuild | null = bakedBuild(),
): Promise<string | null> {
  return Promise.resolve(baked?.commit ?? null);
}
