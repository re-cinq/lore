package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
)

type coveringRequest struct {
	Branch  string `json:"branch"`
	Changes []struct {
		Path   string   `json:"path"`
		Ranges [][2]int `json:"ranges"`
	} `json:"changes"`
}

func TestParseChangedRangesReadsNewSideHunksPerFile(t *testing.T) {
	diff := strings.Join([]string{
		"diff --git a/libs/a/x.ts b/libs/a/x.ts",
		"index 1111111..2222222 100644",
		"--- a/libs/a/x.ts",
		"+++ b/libs/a/x.ts",
		"@@ -10,2 +10,3 @@ export function x() {",
		"@@ -40 +41 @@",
		"diff --git a/pkg/b.go b/pkg/b.go",
		"index 3333333..4444444 100644",
		"--- a/pkg/b.go",
		"+++ b/pkg/b.go",
		"@@ -5,3 +4,0 @@",
		"diff --git a/old.txt b/old.txt",
		"deleted file mode 100644",
		"index 5555555..0000000",
		"--- a/old.txt",
		"+++ /dev/null",
		"@@ -1,2 +0,0 @@",
		"",
	}, "\n")

	got := parseChangedRanges(diff)

	want := []fileChange{
		{"libs/a/x.ts", [][2]int{{10, 12}, {41, 41}}},
		{"pkg/b.go", [][2]int{{4, 4}}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("parseChangedRanges = %v, want %v", got, want)
	}
}

func TestFolderRuleSelectsTestsBesideAndMappedFromChangedFiles(t *testing.T) {
	cases := []struct {
		name     string
		testDirs map[string]string
		changed  []string
		tests    []string
		expected []string
	}{
		{
			name:    "ts colocated",
			changed: []string{"libs/a/src/lib/x.ts"},
			tests: []string{
				"libs/a/src/lib/sub/y.test.ts",
				"libs/a/src/lib/x.test.ts",
				"libs/a/src/other/z.test.ts",
			},
			expected: []string{"libs/a/src/lib/sub/y.test.ts", "libs/a/src/lib/x.test.ts"},
		},
		{
			name:     "go",
			changed:  []string{"pkg/a/b.go"},
			tests:    []string{"pkg/a/b_test.go", "pkg/c/d_test.go"},
			expected: []string{"pkg/a/b_test.go"},
		},
		{
			name:     "maven",
			testDirs: map[string]string{"src/main/java/": "src/test/java/"},
			changed:  []string{"src/main/java/a/B.java"},
			tests:    []string{"src/test/java/a/BTest.java", "src/test/java/z/ZTest.java"},
			expected: []string{"src/test/java/a/BTest.java"},
		},
		{
			name:     "python",
			testDirs: map[string]string{"pkg/": "tests/"},
			changed:  []string{"pkg/sub/mod.py"},
			tests:    []string{"tests/sub/test_mod.py", "tests/other/test_x.py"},
			expected: []string{"tests/sub/test_mod.py"},
		},
		{
			name:     "rust",
			testDirs: map[string]string{"src/": "tests/"},
			changed:  []string{"src/net/tcp.rs"},
			tests:    []string{"tests/net/tcp.rs", "tests/fs/io.rs"},
			expected: []string{"tests/net/tcp.rs"},
		},
		{
			name:     "longest prefix wins",
			testDirs: map[string]string{"src/": "tests/", "src/main/java/": "src/test/java/"},
			changed:  []string{"src/main/java/a/B.java"},
			tests:    []string{"src/test/java/a/BTest.java", "tests/main/java/a/BTest.java"},
			expected: []string{"src/test/java/a/BTest.java"},
		},
		{
			name:     "root file",
			changed:  []string{"Makefile"},
			tests:    []string{"a/a_test.go"},
			expected: nil,
		},
		{
			name:     "changed test selects itself",
			changed:  []string{"x_test.go"},
			tests:    []string{"x_test.go", "a/a_test.go"},
			expected: []string{"x_test.go"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := folderRule(tc.changed, tc.tests, tc.testDirs)
			if len(got) == 0 && len(tc.expected) == 0 {
				return
			}
			if !reflect.DeepEqual(got, tc.expected) {
				t.Fatalf("got %v, want %v", got, tc.expected)
			}
		})
	}
}

func TestRunAllHitMatchesAChangedPathAgainstTheGlobs(t *testing.T) {
	cases := []struct {
		name    string
		changed []string
		globs   []string
		want    bool
	}{
		{"nested lockfile matches a globstar glob", []string{"apps/web/package-lock.json"}, []string{"**/package-lock.json"}, true},
		{"exact path matches among other changes", []string{"go.mod", "a/b.go"}, []string{"go.mod"}, true},
		{"unrelated change matches nothing", []string{"a/b.go"}, []string{"go.mod"}, false},
		{"no globs never hit", []string{"go.mod"}, nil, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := runAllHit(tc.changed, tc.globs); got != tc.want {
				t.Errorf("runAllHit(%v, %v) = %v, want %v", tc.changed, tc.globs, got, tc.want)
			}
		})
	}
}

func TestFetchCoveringTestsPostsTheChangesAndReturnsTheTests(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("method = %q", r.Method)
		}
		if r.URL.Path != "/api/repos/o/r/trace/tests-covering" {
			t.Errorf("path = %q", r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer tok" {
			t.Errorf("auth = %q", got)
		}
		var body coveringRequest
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode: %v", err)
		}
		if body.Branch != "feat/x" || len(body.Changes) != 1 || body.Changes[0].Path != "a.ts" ||
			!reflect.DeepEqual(body.Changes[0].Ranges, [][2]int{{1, 3}}) {
			t.Errorf("body = %+v", body)
		}
		fmt.Fprint(w, `{"tests":["b.test.ts","a.test.ts"]}`)
	}))
	defer srv.Close()

	got, err := fetchCoveringTests(context.Background(), srv.URL, "tok", "o/r", "feat/x",
		[]fileChange{{Path: "a.ts", Ranges: [][2]int{{1, 3}}}}, srv.Client())

	if err != nil {
		t.Fatalf("err = %v", err)
	}
	if want := []string{"a.test.ts", "b.test.ts"}; !reflect.DeepEqual(got, want) {
		t.Errorf("tests = %v, want %v", got, want)
	}
}

func TestFetchCoveringTestsSplitsMoreThan500ChangesIntoChunks(t *testing.T) {
	var mu sync.Mutex
	var sizes []int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body coveringRequest
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode: %v", err)
		}
		mu.Lock()
		sizes = append(sizes, len(body.Changes))
		request := len(sizes)
		mu.Unlock()
		fmt.Fprintf(w, `{"tests":["t%d.test.ts"]}`, request)
	}))
	defer srv.Close()
	changes := make([]fileChange, 501)
	for i := range changes {
		changes[i] = fileChange{Path: fmt.Sprintf("f%d.ts", i), Ranges: [][2]int{{1, 1}}}
	}

	got, err := fetchCoveringTests(context.Background(), srv.URL, "tok", "o/r", "feat/x", changes, srv.Client())

	if err != nil {
		t.Fatalf("err = %v", err)
	}
	if want := []int{500, 1}; !reflect.DeepEqual(sizes, want) {
		t.Errorf("request sizes = %v, want %v", sizes, want)
	}
	if want := []string{"t1.test.ts", "t2.test.ts"}; !reflect.DeepEqual(got, want) {
		t.Errorf("tests = %v, want %v", got, want)
	}
}

func TestFetchCoveringTestsReturnsAnErrorOnAServerError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	defer srv.Close()

	_, err := fetchCoveringTests(context.Background(), srv.URL, "tok", "o/r", "feat/x",
		[]fileChange{{Path: "a.ts", Ranges: [][2]int{{1, 3}}}}, srv.Client())

	if err == nil {
		t.Error("expected an error for a 500 answer")
	}
}

const affectedTestsListing = `[{"id":"a","name":"a","file":"lib/a.test.ts"},{"id":"b","name":"b","file":"lib/sub/b.test.ts"},{"id":"c","name":"c","file":"other/c.test.ts"}]`

// affectedRepo commits the manifest on main, then a branch commit changing lib/x.ts
// (and every path in alsoChanged); the manifest's list command is listCommand.
func affectedRepo(t *testing.T, listCommand, extraManifest string, alsoChanged ...string) string {
	t.Helper()
	dir := t.TempDir()
	gitRun(t, dir, "init", "-q")
	gitRun(t, dir, "config", "user.email", "t@t.com")
	gitRun(t, dir, "config", "user.name", "t")
	gitRun(t, dir, "checkout", "-q", "-b", "main")
	gitRun(t, dir, "remote", "add", "origin", "git@github.com:o/r.git")
	writeFile(t, dir, ".lore/test-commands.yml",
		"list: |\n  "+listCommand+"\nrun: \"true {selector}\"\ncoverage_format: json\n"+extraManifest)
	writeFile(t, dir, "lib/x.ts", "export const x = 1\n")
	gitRun(t, dir, "add", "-A")
	gitRun(t, dir, "commit", "-q", "-m", "init")
	gitRun(t, dir, "checkout", "-q", "-b", "feature")
	writeFile(t, dir, "lib/x.ts", "export const x = 2\n")
	for _, changed := range alsoChanged {
		writeFile(t, dir, changed, "{}\n")
	}
	gitRun(t, dir, "add", "-A")
	gitRun(t, dir, "commit", "-q", "-m", "change")
	return dir
}

func affectedOutput(t *testing.T, dir string) string {
	t.Helper()
	var stdout, logs bytes.Buffer
	if err := runAffected(dir, "main", &stdout, &logs); err != nil {
		t.Fatalf("runAffected: %v", err)
	}
	return strings.TrimSpace(stdout.String())
}

func TestRunAffectedPrintsTheFolderRuleSelectionWithoutAnAPI(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRepo(t, "echo '"+affectedTestsListing+"'", "")

	got := affectedOutput(t, dir)

	if want := `["lib/a.test.ts","lib/sub/b.test.ts"]`; got != want {
		t.Fatalf("stdout = %s, want %s", got, want)
	}
}

func TestRunAffectedAddsTheGraphRuleSelection(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"tests":["other/c.test.ts","gone/d.test.ts"]}`)
	}))
	t.Cleanup(api.Close)
	t.Setenv("LORE_API_URL", api.URL)
	t.Setenv("LORE_INGEST_TOKEN", "token")
	dir := affectedRepo(t, "echo '"+affectedTestsListing+"'", "")

	got := affectedOutput(t, dir)

	if want := `["lib/a.test.ts","lib/sub/b.test.ts","other/c.test.ts"]`; got != want {
		t.Fatalf("stdout = %s, want %s", got, want)
	}
}

func TestRunAffectedPrintsNullWhenAChangedPathMatchesRunAllWhen(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRepo(t, "echo '"+affectedTestsListing+"'", "run_all_when: [\"**/package-lock.json\"]\n", "package-lock.json")

	got := affectedOutput(t, dir)

	if got != "null" {
		t.Fatalf("stdout = %s, want null", got)
	}
}

func TestRunAffectedPrintsNullWhenListFails(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRepo(t, "false", "")

	got := affectedOutput(t, dir)

	if got != "null" {
		t.Fatalf("stdout = %s, want null", got)
	}
}

func TestRunAffectedPrintsNullForAWholeSuiteEntry(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRepo(t, "echo '[]'", "")
	writeFile(t, dir, ".lore/test-commands.yml", "run: \"npm test\"\n")
	gitRun(t, dir, "commit", "-q", "-am", "whole suite")

	if got := affectedOutput(t, dir); got != "null" {
		t.Fatalf("stdout = %q, want null", got)
	}
}

func TestRunAffectedListsTestFilesWithListFilesInsteadOfList(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	listFiles := `list_files: "echo '[\"lib/a.test.ts\",\"lib/sub/b.test.ts\",\"other/c.test.ts\"]'"` + "\n"
	dir := affectedRepo(t, "false", listFiles)

	got := affectedOutput(t, dir)

	if want := `["lib/a.test.ts","lib/sub/b.test.ts"]`; got != want {
		t.Fatalf("stdout = %s, want %s", got, want)
	}
}

func TestRunAffectedNarrowsAWholeSuiteEntryThatDeclaresListFiles(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRepo(t, "false", "")
	writeFile(t, dir, ".lore/test-commands.yml",
		"run: \"npm test\"\nlist_files: \"echo '[\\\"lib/a.test.ts\\\",\\\"other/c.test.ts\\\"]'\"\n")
	gitRun(t, dir, "commit", "-q", "-am", "whole suite with list_files")

	if got, want := affectedOutput(t, dir), `["lib/a.test.ts"]`; got != want {
		t.Fatalf("stdout = %s, want %s", got, want)
	}
}

func TestRunAffectedPrintsNullWhenListFilesOutputIsNotAJSONArray(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRepo(t, "false", "list_files: \"echo not-json\"\n")

	if got := affectedOutput(t, dir); got != "null" {
		t.Fatalf("stdout = %s, want null", got)
	}
}

func TestRunAffectedPrintsNullWhenListFilesFails(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRepo(t, "false", "list_files: \"false\"\n")

	if got := affectedOutput(t, dir); got != "null" {
		t.Fatalf("stdout = %s, want null", got)
	}
}

func TestRunAffectedStripsPathPrefixFromListFilesPaths(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	listFiles := `list_files: "echo '[\"pkg/lib/a.test.ts\"]'"` + "\npath_prefix_strip: \"pkg/\"\n"
	dir := affectedRepo(t, "false", listFiles)

	if got, want := affectedOutput(t, dir), `["lib/a.test.ts"]`; got != want {
		t.Fatalf("stdout = %s, want %s", got, want)
	}
}
