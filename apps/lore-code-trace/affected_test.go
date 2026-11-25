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
