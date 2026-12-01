package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"strings"
	"testing"
)

func TestParseManifestSkipsInvalidEntryWithoutDiscardingValidSiblings(t *testing.T) {
	yaml := `- cwd: "broken"
  list: "echo []"
  coverage_format: json
- cwd: "valid"
  list: |
    printf '%s' '[{"id":"v::1","name":"1","file":"valid/a.go"}]'
  run: |
    printf '%s' '{"passed":true,"covered":[]}' # {selector}
  coverage_format: json
`

	manifests, err := parseManifest([]byte(yaml))
	if err != nil {
		t.Fatalf("parseManifest returned error: %v", err)
	}
	if len(manifests) != 1 {
		t.Fatalf("got %d manifest(s), want 1 valid sibling retained: %+v", len(manifests), manifests)
	}
	if manifests[0].Cwd != "valid" {
		t.Errorf("got Cwd %q, want %q", manifests[0].Cwd, "valid")
	}
}

func TestBuildReportWithScopeSkipsFailingListEntryAndContinuesSiblings(t *testing.T) {
	failing := Manifest{
		List:           "exit 1",
		Run:            `printf '%s' '{"passed":true,"covered":[]}' # {selector}`,
		CoverageFormat: "json",
		Cwd:            ".",
	}
	sibling := echoEntry()

	var log bytes.Buffer
	report, _, err := buildReportWithScope(
		context.Background(),
		[]Manifest{failing, sibling},
		t.TempDir(),
		reportMeta{Commit: "c1", Branch: "main"},
		&log,
		func(Manifest) testScope { return testScope{all: true} },
	)
	if err != nil {
		t.Fatalf("buildReportWithScope returned error: %v (log: %s)", err, log.String())
	}
	if len(report.Tests) != 1 || report.Tests[0].ID != "x::1" {
		t.Errorf("got tests %+v, want sibling test x::1", report.Tests)
	}
	if len(report.Results) != 1 || !report.Results[0].Passed {
		t.Errorf("got results %+v, want passing sibling result", report.Results)
	}
	if log.Len() == 0 {
		t.Error("expected list failure to be logged")
	}
}

func TestBuildReportWithScopeSkipsTimedOutListEntryAndContinuesSiblings(t *testing.T) {
	t.Setenv("LORE_TRACE_LIST_TIMEOUT_MS", "200")

	hanging := Manifest{
		List:           "(sleep 5; echo '[]') & wait",
		Run:            `printf '%s' '{"passed":true,"covered":[]}' # {selector}`,
		CoverageFormat: "json",
		Cwd:            ".",
	}
	sibling := echoEntry()

	var log bytes.Buffer
	report, _, err := buildReportWithScope(
		context.Background(),
		[]Manifest{hanging, sibling},
		t.TempDir(),
		reportMeta{Commit: "c1", Branch: "main"},
		&log,
		func(Manifest) testScope { return testScope{all: true} },
	)
	if err != nil {
		t.Fatalf("buildReportWithScope returned error: %v (log: %s)", err, log.String())
	}
	if len(report.Tests) != 1 || report.Tests[0].ID != "x::1" {
		t.Errorf("got tests %+v, want sibling test x::1", report.Tests)
	}
	if len(report.Results) != 1 || !report.Results[0].Passed {
		t.Errorf("got results %+v, want passing sibling result", report.Results)
	}
	if !strings.Contains(log.String(), "timed out") {
		t.Errorf("expected timeout log line, got: %s", log.String())
	}
}

func TestBuildReportWithScopeSkipsTimedOutTestRunAndContinuesSiblings(t *testing.T) {
	t.Setenv("LORE_TRACE_TIMEOUT_MS", "200")

	hanging := Manifest{
		List:           `printf '%s' '[{"id":"h::1","name":"1","file":"h.go"}]'`,
		Run:            `(sleep 5; printf '%s' '{"passed":true,"covered":[]}') & wait # {selector}`,
		CoverageFormat: "json",
		Cwd:            ".",
	}
	sibling := echoEntry()

	var log bytes.Buffer
	report, _, err := buildReportWithScope(
		context.Background(),
		[]Manifest{hanging, sibling},
		t.TempDir(),
		reportMeta{Commit: "c1", Branch: "main"},
		&log,
		func(Manifest) testScope { return testScope{all: true} },
	)
	if err != nil {
		t.Fatalf("buildReportWithScope returned error: %v (log: %s)", err, log.String())
	}
	for _, r := range report.Results {
		if r.ID == "h::1" {
			t.Errorf("timed-out test h::1 must be skipped, got result %+v", r)
		}
	}
	found := false
	for _, r := range report.Results {
		if r.ID == "x::1" && r.Passed {
			found = true
		}
	}
	if !found {
		t.Errorf("got results %+v, want passing sibling result x::1", report.Results)
	}
	if !strings.Contains(log.String(), "timed out") || !strings.Contains(log.String(), "skipped") {
		t.Errorf("expected timeout skip log line, got: %s", log.String())
	}
}

// Skipping one failing entry must not turn "every entry failed" into an empty,
// error-free report: that report passes the affected-test gate having run nothing
// and, posted with --full, replaces the repo's test graph with nothing.
func TestBuildReportWithScopeErrorsWhenEveryListableEntryFails(t *testing.T) {
	failing := Manifest{
		List:           "exit 1",
		Run:            `printf '%s' '{"passed":true,"covered":[]}' # {selector}`,
		CoverageFormat: "json",
		Cwd:            ".",
	}

	var log bytes.Buffer
	report, _, err := buildReportWithScope(
		context.Background(),
		[]Manifest{failing, failing},
		t.TempDir(),
		reportMeta{Commit: "c1", Branch: "main"},
		&log,
		func(Manifest) testScope { return testScope{all: true} },
	)
	if err == nil {
		t.Fatalf("buildReportWithScope returned no error when every entry failed; got report %+v (log: %s)", report, log.String())
	}
}

// Skipping invalid entries must not turn a list of only invalid entries into an
// empty manifest: that would report nothing, error-free, for a broken config.
func TestParseManifestRefusesPolyglotListWithNoUsableRunEntry(t *testing.T) {
	yaml := `- cwd: "a"
  list: "echo []"
  coverage_format: json
- cwd: "b"
  run: "   "
  coverage_format: json
`

	manifests, err := parseManifest([]byte(yaml))
	if err == nil {
		t.Fatalf("parseManifest accepted a polyglot list with no usable run entry: %+v", manifests)
	}
}

func TestBuildReportWithScopeIsDeterministicAndZeroLLM(t *testing.T) {
	t.Setenv("ANTHROPIC_API_KEY", "")
	t.Setenv("OPENAI_API_KEY", "")
	goMod, err := os.ReadFile("go.mod")
	if err != nil {
		t.Fatalf("reading go.mod: %v", err)
	}
	for _, llmPkg := range []string{"anthropic", "openai", "genai", "vertex"} {
		if strings.Contains(strings.ToLower(string(goMod)), llmPkg) {
			t.Fatalf("go.mod pulls in an LLM client (%s): %s", llmPkg, goMod)
		}
	}
	manifests := []Manifest{{
		List:           `printf '%s' '[{"id":"a::1","name":"1","file":"a_test.go"},{"id":"b::1","name":"1","file":"b_test.go"}]'`,
		Run:            `if [ "{selector}" = "a_test.go" ]; then sleep 0.05; fi; printf '%s' '{"passed":true,"covered":[{"file":"{selector}","startLine":1,"endLine":2}]}'`,
		CoverageFormat: "json",
		Cwd:            ".",
	}, echoEntry()}
	dir := t.TempDir()
	runOnce := func() []byte {
		report, _, rerr := buildReportWithScope(context.Background(), manifests, dir, reportMeta{Commit: "c1", Branch: "main"}, io.Discard, func(Manifest) testScope { return testScope{all: true} })
		if rerr != nil {
			t.Fatalf("buildReportWithScope returned error: %v", rerr)
		}
		encoded, merr := json.Marshal(report)
		if merr != nil {
			t.Fatalf("json.Marshal returned error: %v", merr)
		}
		return encoded
	}
	first, second := runOnce(), runOnce()
	if !bytes.Equal(first, second) {
		t.Fatalf("reports differ across identical runs:\nfirst:  %s\nsecond: %s", first, second)
	}
	if strings.Index(string(first), `"id":"a::1"`) <= 0 || strings.Index(string(first), `"id":"a::1"`) > strings.Index(string(first), `"id":"b::1"`) {
		t.Errorf("expected deterministic order a::1 before b::1 despite slower a_test.go, got %s", first)
	}
}
