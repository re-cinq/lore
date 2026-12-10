package main

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A narrowed scope with no test file in it neither lists nor runs: the list
// walks the whole suite only to keep none of it. The empty report still posts,
// as empty arrays, so lore-api advances the ingest state.
func TestBuildReportNeitherListsNorRunsWhenNoTestFileIsInScope(t *testing.T) {
	dir := t.TempDir()
	m := Manifest{
		List:           `echo list >> called.log; printf '%s' '[{"id":"a::1","name":"1","file":"a_test.go"}]'`,
		Run:            `echo run >> called.log; printf '%s' '{"passed":true,"covered":[]}' # {selector}`,
		RunMany:        `echo run_many >> called.log; cat >/dev/null; printf '{}'`,
		CoverageFormat: "json",
		Cwd:            ".",
	}

	report, err := buildReport(context.Background(), m, dir, reportMeta{Commit: "c1", Branch: "main"}, onlyFiles(nil), 2, io.Discard)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if called, err := os.ReadFile(filepath.Join(dir, "called.log")); err == nil {
		t.Errorf("commands ran for an empty scope: %q", called)
	}
	body, _ := json.Marshal(report)
	if !strings.Contains(string(body), `"tests":[]`) || !strings.Contains(string(body), `"results":[]`) || report.Commit != "c1" {
		t.Errorf("report = %s, want commit c1 with empty tests and results", body)
	}
}

// A narrowed scope reaches the list command on stdin, one file per line, with
// LORE_LIST_FROM_STDIN=1, so a list that knows the selection lists only those
// files and not the whole suite.
func TestBuildReportHandsTheScopedFilesToTheListOnStdin(t *testing.T) {
	dir := t.TempDir()
	listJSON := `[{"id":"a::1","name":"1","file":"a_test.go"}]`
	m := Manifest{
		List:           `echo "$LORE_LIST_FROM_STDIN" > env.txt; cat > stdin.txt; printf '%s' '` + listJSON + `'`,
		Run:            `printf '%s' '{"passed":true,"covered":[]}' # {selector}`,
		CoverageFormat: "json",
		Cwd:            ".",
	}

	if _, err := buildReport(context.Background(), m, dir, reportMeta{}, onlyFiles([]string{"b_test.go", "a_test.go"}), 2, io.Discard); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	env, _ := os.ReadFile(filepath.Join(dir, "env.txt"))
	stdin, _ := os.ReadFile(filepath.Join(dir, "stdin.txt"))
	if string(env) != "1\n" || string(stdin) != "a_test.go\nb_test.go\n" {
		t.Errorf("list saw LORE_LIST_FROM_STDIN=%q and stdin %q, want \"1\" and the sorted scope", env, stdin)
	}
}

// Every test in scope (a full ingest, a run_all_when hit, no base) lists the
// whole suite as before: no selection flag and nothing on stdin.
func TestBuildReportListsTheWholeSuiteWithoutASelectionForEveryTest(t *testing.T) {
	dir := t.TempDir()
	listJSON := `[{"id":"a::1","name":"1","file":"a_test.go"}]`
	m := Manifest{
		List:           `echo "${LORE_LIST_FROM_STDIN:-unset}" > env.txt; cat > stdin.txt; printf '%s' '` + listJSON + `'`,
		Run:            `printf '%s' '{"passed":true,"covered":[]}' # {selector}`,
		CoverageFormat: "json",
		Cwd:            ".",
	}

	if _, err := buildReport(context.Background(), m, dir, reportMeta{}, everyTest, 2, io.Discard); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	env, _ := os.ReadFile(filepath.Join(dir, "env.txt"))
	stdin, _ := os.ReadFile(filepath.Join(dir, "stdin.txt"))
	if string(env) != "unset\n" || len(stdin) != 0 {
		t.Errorf("list saw LORE_LIST_FROM_STDIN=%q and stdin %q, want unset and empty", env, stdin)
	}
}

// run_many with no file runs nothing and fails nothing: its budget is the
// per-file timeout times the file count, so zero files "timed out after 0s".
func TestRunManyFilesRunsNothingForNoFiles(t *testing.T) {
	dir := t.TempDir()
	m := Manifest{RunMany: `echo run_many > called.log; cat >/dev/null; printf '{}'`, CoverageFormat: "json", Cwd: "."}

	got, err := runManyFiles(context.Background(), m, nil, dir, time.Minute, io.Discard)

	if err != nil || len(got) != 0 {
		t.Fatalf("runManyFiles(no files) = %v, %v; want an empty answer and no error", got, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "called.log")); err == nil {
		t.Error("run_many ran for no files")
	}
}
