package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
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

// fetchCoveringTests asks lore-api which tests cover the changed lines, as the
// default branch's coverage says (lore-api keeps no branch's); sorted, without
// duplicates.
func fetchCoveringTests(ctx context.Context, apiBase, token, repo string, changes []fileChange, client *http.Client) ([]string, error) {
	found := map[string]bool{}
	for start := 0; start < len(changes); start += coveringChunkSize {
		chunk := changes[start:min(start+coveringChunkSize, len(changes))]
		tests, err := postCoveringChunk(ctx, apiBase, token, repo, chunk, client)
		if err != nil {
			return nil, err
		}
		for _, test := range tests {
			found[test] = true
		}
	}
	return sortedKeys(found), nil
}

func postCoveringChunk(ctx context.Context, apiBase, token, repo string, chunk []fileChange, client *http.Client) ([]string, error) {
	payload := make([]fileChange, len(chunk))
	for i, change := range chunk {
		payload[i] = change
		if change.Ranges == nil {
			payload[i].Ranges = [][2]int{}
		}
	}
	body, err := json.Marshal(map[string]any{"changes": payload})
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
	return sortedKeys(selected)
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

// runAffected prints the JSON array of test files a change since base affects,
// or null when every test must run.
func runAffected(startDir, base string, stdout, logw io.Writer) error {
	if os.Getenv("LORE_DB_HOST") != "" {
		return fmt.Errorf("refusing to run: test commands execute only in a trusted sandbox (CI/local), not the shared server")
	}
	files, all, err := selectAffected(context.Background(), startDir, base, false, logw)
	if err != nil {
		return err
	}
	if all {
		files = nil
	}
	return json.NewEncoder(stdout).Encode(files)
}

// changeSet is what git says a branch changed since its merge base, with the
// identity the graph lookup is asked under.
type changeSet struct {
	root, branch, repo, mergeBase string
	changed                       []string
	ranges                        []fileChange
}

func readChangeSet(root, base string) (changeSet, error) {
	_, branch, repo, err := gitMeta(root)
	if err != nil {
		return changeSet{}, err
	}
	mergeBase, err := gitOutput(root, "merge-base", base, "HEAD")
	if err != nil {
		return changeSet{}, err
	}
	changed, _, err := changedSince(root, mergeBase)
	if err != nil {
		return changeSet{}, err
	}
	diff, err := gitOutput(root, "diff", "-U0", "--no-color", mergeBase)
	if err != nil {
		return changeSet{}, err
	}
	return changeSet{root, branch, repo, mergeBase, changed, parseChangedRanges(diff)}, nil
}

// selectAffected answers the affected test files, or all when the change reaches
// every test (a run-all path, an unreadable list, a related command that says so).
func selectAffected(ctx context.Context, startDir, base string, skipRunWholeEntries bool, logw io.Writer) (files []string, all bool, err error) {
	root, err := gitOutput(startDir, "rev-parse", "--show-toplevel")
	if err != nil {
		return nil, false, fmt.Errorf("not inside a git repo: %w", err)
	}
	manifests, err := readManifests(root)
	if err != nil {
		return nil, false, err
	}
	changes, err := readChangeSet(root, base)
	if err != nil {
		return nil, false, err
	}

	listed := map[string]bool{}
	selected := map[string]bool{}
	for _, m := range manifests {
		entryListed, entrySelected, all := entrySelection(ctx, m, changes, skipRunWholeEntries, logw)
		if all {
			return nil, true, nil
		}
		addAll(listed, entryListed)
		addAll(selected, entrySelected)
	}
	addAll(selected, graphTests(ctx, changes.repo, nonTestChanges(changes.ranges, listed), logw))

	files = []string{}
	for _, test := range sortedKeys(selected) {
		if listed[test] {
			files = append(files, test)
		}
	}
	return files, false, nil
}

// entrySelection answers the tests one manifest entry lists and the ones the
// change affects by its folder rule and related command; all when the entry
// cannot narrow.
func entrySelection(ctx context.Context, m Manifest, changes changeSet, skipRunWholeEntries bool, logw io.Writer) (listed, selected []string, all bool) {
	if runAllHit(changes.changed, m.RunAllWhen) {
		return nil, nil, true
	}
	if m.runsWhole() && m.ListFiles == "" {
		return nil, nil, !skipRunWholeEntries
	}
	listed, err := listTestFiles(ctx, m, changes.root)
	if err != nil {
		fmt.Fprintf(logw, "[lore-code-trace] list command failed — every test is affected: %v\n", err)
		return nil, nil, true
	}
	selected = folderRule(changes.changed, listed, m.TestDirs)
	if strings.TrimSpace(m.Related) == "" {
		return listed, selected, false
	}
	scope := scopeFor(ctx, m, changes.root, changes.mergeBase, logw)
	for file := range scope.files {
		selected = append(selected, file)
	}
	return listed, selected, scope.all
}

// listTestFiles runs the entry's list command and answers its repo-relative test files.
func listTestFiles(ctx context.Context, m Manifest, root string) ([]string, error) {
	if m.ListFiles != "" {
		return listFilesCommand(ctx, m, filepath.Join(root, m.Cwd))
	}
	tests, err := listTests(ctx, m, filepath.Join(root, m.Cwd), everyTest)
	if err != nil {
		return nil, err
	}
	files := make([]string, len(tests))
	for i, test := range tests {
		files[i] = test.File
	}
	return files, nil
}

// listFilesCommand runs the entry's list_files command: a JSON array of test file paths.
func listFilesCommand(ctx context.Context, m Manifest, runCwd string) ([]string, error) {
	out, err := runCommand(ctx, m.ListFiles, runCwd, listTimeout())
	if err != nil {
		return nil, fmt.Errorf("list_files command failed: %w", err)
	}
	var files []string
	if err := json.Unmarshal(out, &files); err != nil {
		return nil, fmt.Errorf("expected a JSON array of file paths from list_files: %w", err)
	}
	for i := range files {
		files[i] = stripPrefix(files[i], m.PathPrefixStrip)
	}
	return files, nil
}

func addAll(set map[string]bool, items []string) {
	for _, item := range items {
		set[item] = true
	}
}

func sortedKeys(set map[string]bool) []string {
	keys := make([]string, 0, len(set))
	for key := range set {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func nonTestChanges(changes []fileChange, listed map[string]bool) []fileChange {
	var sources []fileChange
	for _, change := range changes {
		if !listed[change.Path] {
			sources = append(sources, change)
		}
	}
	return sources
}

// graphTests asks lore-api which tests cover the changes; a failure leaves the
// folder rule alone to decide.
func graphTests(ctx context.Context, repo string, changes []fileChange, logw io.Writer) []string {
	apiBase := strings.TrimRight(os.Getenv("LORE_API_URL"), "/")
	if apiBase == "" || len(changes) == 0 {
		return nil
	}
	identity, err := identityTransportFromEnv(apiBase)
	if err == nil {
		client := &http.Client{Timeout: deltaRequestTimeout, Transport: identity}
		var tests []string
		if tests, err = fetchCoveringTests(ctx, apiBase, os.Getenv("LORE_INGEST_TOKEN"), repo, changes, client); err == nil {
			return tests
		}
	}
	fmt.Fprintf(logw, "[lore-code-trace] graph lookup failed — using the folder rule only: %v\n", err)
	return nil
}
