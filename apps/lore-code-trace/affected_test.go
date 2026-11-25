package main

import (
	"reflect"
	"strings"
	"testing"
)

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
