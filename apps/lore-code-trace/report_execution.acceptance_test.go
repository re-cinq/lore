package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestBuildReportRetainsAnchorHashOnMatchedNativeSnapshots(t *testing.T) {
	declaration := `  it("adds numbers", () => {`
	wantHash, ok := anchorHashOf(declaration)
	if !ok {
		t.Fatal("expected anchorHashOf to hash declaration")
	}

	writeRepo := func(t *testing.T) string {
		t.Helper()
		dir := t.TempDir()
		testFile := filepath.Join(dir, "src", "a.test.ts")
		if err := os.MkdirAll(filepath.Dir(testFile), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(testFile, []byte("// line 1\n"+declaration+"\n  });\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		return dir
	}

	t.Run("run", func(t *testing.T) {
		dir := writeRepo(t)
		discovered := []TestDescriptor{nativeTest("adds numbers", "unknown", 2)}
		executed := []TestDescriptor{nativeTest("adds numbers", "passed", 2)}
		m := Manifest{
			List:           printfJSON(t, discovered),
			Run:            printfJSON(t, RunResult{Passed: true, Tests: executed, Covered: []CoveredChunk{}}) + " # {selector}",
			CoverageFormat: "json",
			Cwd:            ".",
		}
		report, err := buildReport(context.Background(), m, dir, reportMeta{Commit: "abc", Branch: "main"}, everyTest, 2, io.Discard)
		if err != nil {
			t.Fatal(err)
		}
		if len(report.Tests) != 1 {
			t.Fatalf("tests = %d, want 1", len(report.Tests))
		}
		if report.Tests[0].Execution == nil || report.Tests[0].Execution.Status != "passed" {
			t.Fatalf("execution = %#v, want passed", report.Tests[0].Execution)
		}
		if report.Tests[0].AnchorHash != wantHash {
			t.Fatalf("matched descriptor AnchorHash = %q, want %q", report.Tests[0].AnchorHash, wantHash)
		}
	})

	t.Run("run_many", func(t *testing.T) {
		dir := writeRepo(t)
		discovered := []TestDescriptor{nativeTest("adds numbers", "unknown", 2)}
		executed := []TestDescriptor{nativeTest("adds numbers", "passed", 2)}
		m := Manifest{
			List:           printfJSON(t, discovered),
			Run:            "exit 1 # {selector}",
			RunMany:        "cat >/dev/null; " + printfJSON(t, map[string]RunResult{"src/a.test.ts": {Passed: true, Tests: executed, Covered: []CoveredChunk{}}}),
			CoverageFormat: "json",
			Cwd:            ".",
		}
		report, err := buildReport(context.Background(), m, dir, reportMeta{Commit: "abc", Branch: "main"}, everyTest, 2, io.Discard)
		if err != nil {
			t.Fatal(err)
		}
		if len(report.Tests) != 1 {
			t.Fatalf("tests = %d, want 1", len(report.Tests))
		}
		if report.Tests[0].Execution == nil || report.Tests[0].Execution.Status != "passed" {
			t.Fatalf("execution = %#v, want passed", report.Tests[0].Execution)
		}
		if report.Tests[0].AnchorHash != wantHash {
			t.Fatalf("matched descriptor AnchorHash = %q, want %q", report.Tests[0].AnchorHash, wantHash)
		}
	})
}
