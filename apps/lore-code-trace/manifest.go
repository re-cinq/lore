package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"gopkg.in/yaml.v3"
)

// Manifest mirrors libs/shared/src/test-command-manifest.ts: the per-repo
// .lore/test-commands.yml that declares how to list and run the project's tests.
// Only Run is required — a whole-suite entry that runs whole declares just Run,
// with no List, no {selector}, and no CoverageFormat.
type Manifest struct {
	List            string            `yaml:"list"`
	ListFiles       string            `yaml:"list_files"`
	Run             string            `yaml:"run"`
	RunMany         string            `yaml:"run_many"`
	Related         string            `yaml:"related"`
	CoverageFormat  string            `yaml:"coverage_format"`
	Cwd             string            `yaml:"cwd"`
	PathPrefixStrip string            `yaml:"path_prefix_strip"`
	RunAllWhen      []string          `yaml:"run_all_when"`
	TestDirs        map[string]string `yaml:"test_dirs"`
}

// runsWhole reports an honest run-whole entry: it declares no list, so it has no
// tests to enumerate and nothing a report could attribute to one of them.
func (m Manifest) runsWhole() bool {
	return strings.TrimSpace(m.List) == ""
}

var validCoverageFormats = map[string]bool{"lcov": true, "cobertura": true, "json": true}

// parseManifest decodes and validates a test-commands manifest. A polyglot repo
// may declare a YAML list; all entries are validated and returned. A single-entry
// object is wrapped in a one-element slice.
func parseManifest(data []byte) ([]Manifest, error) {
	var entries []Manifest
	if err := yaml.Unmarshal(data, &entries); err == nil && len(entries) > 0 {
		valid := make([]Manifest, 0, len(entries))
		for _, e := range entries {
			m, err := validateManifest(e)
			if err != nil {
				fmt.Fprintf(os.Stderr, "[lore-code-trace] skipping invalid manifest entry: %v\n", err)
				continue
			}
			valid = append(valid, m)
		}
		if len(valid) == 0 {
			return nil, fmt.Errorf("manifest: no entry has a usable run command")
		}
		return valid, nil
	}
	var single Manifest
	if err := yaml.Unmarshal(data, &single); err != nil {
		return nil, fmt.Errorf("parsing test-commands manifest: %w", err)
	}
	m, err := validateManifest(single)
	if err != nil {
		return nil, err
	}
	return []Manifest{m}, nil
}

// validateManifest mirrors the relaxed TS parser (#1604 / #1601): run is the only
// required field. A missing list, a run without {selector}, and an unknown
// coverage_format are all honest run-whole traits, not errors — an unknown
// coverage_format is cleared to empty rather than rejected.
func validateManifest(m Manifest) (Manifest, error) {
	if strings.TrimSpace(m.Run) == "" {
		return Manifest{}, fmt.Errorf("manifest: run command is required")
	}
	if !validCoverageFormats[m.CoverageFormat] {
		m.CoverageFormat = ""
	}
	if m.Cwd == "" {
		m.Cwd = "."
	}
	return m, nil
}

// readManifests loads the repo's test-command manifest entries.
func readManifests(root string) ([]Manifest, error) {
	data, err := os.ReadFile(filepath.Join(root, manifestRelPath))
	if err != nil {
		return nil, fmt.Errorf("reading %s: %w", manifestRelPath, err)
	}
	return parseManifest(data)
}
