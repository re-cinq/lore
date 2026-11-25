package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const affectedRunManifest = `list: |
  echo '[{"id":"a","name":"a","file":"lib/a.test.ts"},{"id":"bad","name":"bad","file":"bad/bad.test.ts"},{"id":"c","name":"c","file":"other/c.test.ts"}]'
run: |
  echo {selector} >> ran.log; case "{selector}" in *bad*) echo '{"passed":false,"covered":[]}';; *) echo '{"passed":true,"covered":[]}';; esac
coverage_format: json
`

const crashingRunManifest = `list: |
  echo '[{"id":"crash","name":"crash","file":"crash/crash.test.ts"}]'
run: |
  case "{selector}" in *crash*) exit 3;; *) echo '{"passed":true,"covered":[]}';; esac
coverage_format: json
`

// affectedRunRepo commits the manifest on main, then a branch commit changing changedFile.
func affectedRunRepo(t *testing.T, changedFile string) string {
	t.Helper()
	return affectedRunRepoWith(t, affectedRunManifest, changedFile)
}

func affectedRunRepoWith(t *testing.T, manifest string, changedFile string) string {
	t.Helper()
	dir := t.TempDir()
	gitRun(t, dir, "init", "-q")
	gitRun(t, dir, "config", "user.email", "t@t.com")
	gitRun(t, dir, "config", "user.name", "t")
	gitRun(t, dir, "checkout", "-q", "-b", "main")
	gitRun(t, dir, "remote", "add", "origin", "git@github.com:o/r.git")
	writeFile(t, dir, ".lore/test-commands.yml", manifest)
	writeFile(t, dir, changedFile, "1\n")
	gitRun(t, dir, "add", "-A")
	gitRun(t, dir, "commit", "-q", "-m", "init")
	gitRun(t, dir, "checkout", "-q", "-b", "feature")
	writeFile(t, dir, changedFile, "2\n")
	gitRun(t, dir, "add", "-A")
	gitRun(t, dir, "commit", "-q", "-m", "change")
	return dir
}

func ranLog(t *testing.T, dir string) string {
	t.Helper()
	content, err := os.ReadFile(filepath.Join(dir, "ran.log"))
	if os.IsNotExist(err) {
		return ""
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(content)
}

func TestAffectedRunRunsOnlyTheSelectedTestFiles(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRunRepo(t, "lib/x.ts")
	var stdout bytes.Buffer

	err := run(dir, false, false, "main", &stdout)

	if err != nil {
		t.Fatalf("run: %v", err)
	}
	log := ranLog(t, dir)
	if !strings.Contains(log, "lib/a.test.ts") || strings.Contains(log, "other/c.test.ts") {
		t.Fatalf("ran.log = %q, want lib/a.test.ts and not other/c.test.ts", log)
	}
}

func TestAffectedRunRunsNothingWhenNoTestIsAffected(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRunRepo(t, "docs/readme.md")
	var stdout bytes.Buffer

	err := run(dir, false, false, "main", &stdout)

	if err != nil {
		t.Fatalf("run: %v", err)
	}
	if log := ranLog(t, dir); log != "" {
		t.Fatalf("ran.log = %q, want nothing run", log)
	}
}

func TestAffectedRunFailsWhenASelectedTestFails(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRunRepo(t, "bad/x.ts")
	var stdout bytes.Buffer

	err := run(dir, false, false, "main", &stdout)

	if err == nil {
		t.Fatal("run returned nil, want an error for the failing bad/bad.test.ts")
	}
}

func TestAffectedRunFailsWhenASelectedTestFileCrashes(t *testing.T) {
	t.Setenv("LORE_API_URL", "")
	dir := affectedRunRepoWith(t, crashingRunManifest, "crash/x.ts")
	var stdout bytes.Buffer

	err := run(dir, false, false, "main", &stdout)

	if err == nil {
		t.Fatal("run returned nil, want an error for the crashing crash/crash.test.ts")
	}
}
