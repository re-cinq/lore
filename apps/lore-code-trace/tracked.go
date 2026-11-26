package main

import (
	"fmt"
	"os"
)

// maxIngestBodyBytes is lore-api's cap on an ingest body
// (MAX_INGEST_DELTA_BODY_BYTES, 16 MiB), less headroom for the request's own
// framing.
const maxIngestBodyBytes = 16<<20 - 64<<10

// pathsOutside is the tree's paths the selection does not name, in tree order;
// an empty list, never nil, when it names them all.
func pathsOutside(tree, selection []string) []string {
	named := setOf(selection...)
	rest := []string{}
	for _, path := range tree {
		if _, ok := named[path]; !ok {
			rest = append(rest, path)
		}
	}
	return rest
}

// maxTrackedPaths is the most paths lore-api takes in tracked
// (MAX_TRACKED_PATHS in apps/lore-api/src/transport/routes/ingest/ingest-delta.ts):
// change both together. A longer list is a 400 for the whole chunk.
const maxTrackedPaths = 500_000

// trackedCaps are lore-api's limits on a last chunk's tracked list; zero means
// the server's own.
type trackedCaps struct {
	bytes, paths int
}

// trackedWithin keeps a last chunk's tracked list while it holds no more paths
// than lore-api takes and the chunk's body, as size measures it with the list
// in, stays within lore-api's cap; past either the chunk goes as a runner
// without the list would send it, which lore-api reads as no tree to prune
// against, and the run says so.
func trackedWithin(tracked *[]string, size func() int, caps trackedCaps, kind string) *[]string {
	if tracked == nil {
		return nil
	}
	bytes, paths := caps.bytes, caps.paths
	if bytes <= 0 {
		bytes = maxIngestBodyBytes
	}
	if paths <= 0 {
		paths = maxTrackedPaths
	}
	if len(*tracked) > paths {
		fmt.Fprintf(os.Stderr, "lore-code-trace: %s: the tracked list holds %d paths, more than lore-api's %d; posting the last chunk without it, so lore-api prunes nothing beyond the deleted paths\n", kind, len(*tracked), paths)
		return nil
	}
	if size() <= bytes {
		return tracked
	}
	fmt.Fprintf(os.Stderr, "lore-code-trace: %s: the tracked list would take the last chunk past %d bytes; posting it without, so lore-api prunes nothing beyond the deleted paths\n", kind, bytes)
	return nil
}
