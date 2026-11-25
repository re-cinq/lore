package main

import (
	"path"
	"regexp"
	"sort"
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

// foldersOf names the folder beside a changed file and the folder its mapped
// test directory holds, the longest matching testDirs key winning.
func foldersOf(file string, testDirs map[string]string) []string {
	var folders []string
	if dir := path.Dir(file); dir != "." {
		folders = append(folders, dir)
	}
	longestKey := ""
	for key := range testDirs {
		if strings.HasPrefix(file, key) && len(key) > len(longestKey) {
			longestKey = key
		}
	}
	if longestKey != "" {
		folders = append(folders, path.Dir(testDirs[longestKey]+strings.TrimPrefix(file, longestKey)))
	}
	return folders
}

// folderRule selects the tests that are a changed file or sit in a folder
// beside or mapped from one; sorted, without duplicates.
func folderRule(changed []string, tests []string, testDirs map[string]string) []string {
	selected := map[string]bool{}
	for _, file := range changed {
		for _, test := range tests {
			if test == file {
				selected[test] = true
			}
		}
		for _, dir := range foldersOf(file, testDirs) {
			for _, test := range tests {
				if strings.HasPrefix(test, dir+"/") {
					selected[test] = true
				}
			}
		}
	}
	var picked []string
	for test := range selected {
		picked = append(picked, test)
	}
	sort.Strings(picked)
	return picked
}

// runAllHit reports whether any changed path matches one of the run_all_when globs.
func runAllHit(changed []string, globs []string) bool {
	for _, changedPath := range changed {
		if matchesAnyGlob(changedPath, globs) {
			return true
		}
	}
	return false
}
