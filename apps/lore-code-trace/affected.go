package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// fileChange is one file's new-side line ranges from a zero-context diff.
type fileChange struct {
	Path   string   `json:"path"`
	Ranges [][2]int `json:"ranges"`
}

const coveringChunkSize = 500

// fetchCoveringTests asks lore-api which tests cover the changed lines; sorted,
// without duplicates.
func fetchCoveringTests(ctx context.Context, apiBase, token, repo, branch string, changes []fileChange, client *http.Client) ([]string, error) {
	found := map[string]bool{}
	for start := 0; start < len(changes); start += coveringChunkSize {
		chunk := changes[start:min(start+coveringChunkSize, len(changes))]
		tests, err := postCoveringChunk(ctx, apiBase, token, repo, branch, chunk, client)
		if err != nil {
			return nil, err
		}
		for _, test := range tests {
			found[test] = true
		}
	}
	merged := []string{}
	for test := range found {
		merged = append(merged, test)
	}
	sort.Strings(merged)
	return merged, nil
}

func postCoveringChunk(ctx context.Context, apiBase, token, repo, branch string, chunk []fileChange, client *http.Client) ([]string, error) {
	payload := make([]fileChange, len(chunk))
	for i, change := range chunk {
		payload[i] = change
		if change.Ranges == nil {
			payload[i].Ranges = [][2]int{}
		}
	}
	body, err := json.Marshal(map[string]any{"branch": branch, "changes": payload})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		repoURL(apiBase, repo, "/trace/tests-covering"), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetching covering tests: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("covering tests returned %s", resp.Status)
	}
	var answer struct {
		Tests []string `json:"tests"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&answer); err != nil {
		return nil, fmt.Errorf("decoding covering tests: %w", err)
	}
	return answer.Tests, nil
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
