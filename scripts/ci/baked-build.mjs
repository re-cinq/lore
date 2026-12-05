// What the adapter's bundle is told about itself at build time (specs/npx-install
// FR-004). A release stamps the tag's version into the manifest before the build
// (stamp-npm-version.mjs) and builds on Actions, which names the commit in
// GITHUB_SHA; a build in a checkout has an unstamped manifest and the working
// tree's HEAD, which `head` reads only when it is asked, so a release build
// needs no git.
export const UNSTAMPED = "0.0.0";
export const DEV_VERSION = "0.0.0-dev";

export function bakedBuild({ manifestVersion, githubSha, head }) {
  return {
    version: manifestVersion === UNSTAMPED ? DEV_VERSION : manifestVersion,
    commit: githubSha || head(),
  };
}

export function definesOf(build) {
  return {
    __LORE_VERSION__: JSON.stringify(build.version),
    __LORE_COMMIT__: JSON.stringify(build.commit),
  };
}
