package main

import (
	"context"
	"io"
	"os/exec"
	"strings"
	"testing"
)

const ingestScopeBaseManifest = `list: |
  echo '[{"id":"a","name":"a","file":"lib/a.test.ts"},{"id":"c","name":"c","file":"other/c.test.ts"}]'
run: |
  echo {selector} >> ran.log; echo '{"passed":true,"covered":[]}'
coverage_format: json
`

func ingestScopeRun(t *testing.T, extraManifest string, useIngestedBase bool) (string, bool) {
	t.Helper()
	t.Setenv("LORE_API_URL", "")
	dir := affectedRunRepoWith(t, ingestScopeBaseManifest+extraManifest, "lib/x.ts")
	manifests, err := readManifests(dir)
	if err != nil {
		t.Fatal(err)
	}
	ingestedBase := ""
	if useIngestedBase {
		out, err := exec.Command("git", "-C", dir, "rev-parse", "main").Output()
		if err != nil {
			t.Fatal(err)
		}
		ingestedBase = strings.TrimSpace(string(out))
	}

	_, narrowed, err := buildCombinedReport(context.Background(), manifests, dir, ingestedBase, reportMeta{}, io.Discard)

	if err != nil {
		t.Fatalf("buildCombinedReport: %v", err)
	}
	return ranLog(t, dir), narrowed
}

func TestIngestScopeNarrowsToTheAffectedFilesWithoutARelatedCommand(t *testing.T) {
	log, narrowed := ingestScopeRun(t, "", true)

	if !strings.Contains(log, "lib/a.test.ts") || strings.Contains(log, "other/c.test.ts") {
		t.Fatalf("ran.log = %q, want lib/a.test.ts and not other/c.test.ts", log)
	}
	if !narrowed {
		t.Fatal("narrowed = false, want true")
	}
}

func TestIngestScopeAddsTheRelatedCommandsFiles(t *testing.T) {
	log, narrowed := ingestScopeRun(t, "related: |\n  echo '[\"other/c.test.ts\"]'\n", true)

	if !strings.Contains(log, "lib/a.test.ts") || !strings.Contains(log, "other/c.test.ts") {
		t.Fatalf("ran.log = %q, want both test files", log)
	}
	if !narrowed {
		t.Fatal("narrowed = false, want true")
	}
}

func TestIngestScopeRunsEveryTestWhenARunAllWhenPathChanges(t *testing.T) {
	log, narrowed := ingestScopeRun(t, "run_all_when: [\"lib/x.ts\"]\n", true)

	if !strings.Contains(log, "lib/a.test.ts") || !strings.Contains(log, "other/c.test.ts") {
		t.Fatalf("ran.log = %q, want both test files", log)
	}
	if narrowed {
		t.Fatal("narrowed = true, want false")
	}
}

func TestIngestScopeRunsEveryTestWithoutAnIngestedCommit(t *testing.T) {
	log, narrowed := ingestScopeRun(t, "", false)

	if !strings.Contains(log, "lib/a.test.ts") || !strings.Contains(log, "other/c.test.ts") {
		t.Fatalf("ran.log = %q, want both test files", log)
	}
	if narrowed {
		t.Fatal("narrowed = true, want false")
	}
}
