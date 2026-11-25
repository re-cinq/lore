package main

import (
	"regexp"
	"strconv"
	"strings"
)

// fileChange is one file's new-side line ranges from a zero-context diff.
type fileChange struct {
	Path   string
	Ranges [][2]int
}

var hunkHeader = regexp.MustCompile(`^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@`)

// parseChangedRanges reads `git diff -U0`: the new-side lines each hunk covers,
// per file. A deleted file has no new side, so it and its hunks are dropped.
func parseChangedRanges(diffU0 string) []fileChange {
	var changes []fileChange
	isDeleted := false
	for _, line := range strings.Split(diffU0, "\n") {
		if path, isFile := strings.CutPrefix(line, "+++ "); isFile {
			isDeleted = path == "/dev/null"
			if !isDeleted {
				changes = append(changes, fileChange{Path: strings.TrimPrefix(path, "b/")})
			}
			continue
		}
		hunk := hunkHeader.FindStringSubmatch(line)
		if hunk == nil || isDeleted {
			continue
		}
		last := &changes[len(changes)-1]
		last.Ranges = append(last.Ranges, hunkRange(hunk[1], hunk[2]))
	}
	return changes
}

func hunkRange(startText, countText string) [2]int {
	start, _ := strconv.Atoi(startText)
	count := 1
	if countText != "" {
		count, _ = strconv.Atoi(countText)
	}
	return [2]int{start, max(start, start+count-1)}
}
