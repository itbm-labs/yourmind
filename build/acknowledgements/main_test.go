package main

import (
	"bytes"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"unicode"
)

// root is the repository's root, from this package's folder.
var root = filepath.Join("..", "..")

var (
	loadOnce   sync.Once
	loaded     *sources
	loadFailed error
)

// testSources loads the sources once for all the tests, since go list takes
// a moment. It also opens go.mod and go.sum, and lists the folders and looks
// at the files of every package of YourMind's that the app links, so that go
// test runs the tests again, rather than reusing a cached result, when a
// dependency or an import changes, a new file's among them: go list's own
// reads don't count towards the test cache.
func testSources(t *testing.T) *sources {
	t.Helper()
	loadOnce.Do(func() { loaded, loadFailed = load(root) })
	if loadFailed != nil {
		t.Fatalf("listing what YourMind includes: %v", loadFailed)
	}
	for _, name := range []string{"go.mod", "go.sum"} {
		if _, err := os.ReadFile(filepath.Join(root, name)); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range loaded.packages {
		if p.Module == nil || !p.Module.Main {
			continue
		}
		_, _ = os.ReadDir(p.Dir)
		for _, name := range p.files() {
			_, _ = os.Stat(filepath.Join(p.Dir, name))
		}
	}
	return loaded
}

func TestPageIsCurrent(t *testing.T) {
	src := testSources(t)
	entries, err := build(src)
	if err != nil {
		t.Fatal(err)
	}
	want, err := render(entries)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "frontend", "acknowledgements.html")
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(got, want) {
		return
	}
	gotLines, wantLines := strings.Split(string(got), "\n"), strings.Split(string(want), "\n")
	for i := range max(len(gotLines), len(wantLines)) {
		g, w := line(gotLines, i), line(wantLines, i)
		if g != w {
			t.Fatalf("frontend/acknowledgements.html is out of date: run make acknowledgements.\nLine %d is\n\t%s\nbut should be\n\t%s", i+1, g, w)
		}
	}
}

// line returns line i, or "(none)" past the end.
func line(lines []string, i int) string {
	if i < len(lines) {
		return lines[i]
	}
	return "(none)"
}

func TestModulesAndPackagesAreListed(t *testing.T) {
	src := testSources(t)
	for _, err := range slices.Concat(checkModules(src), checkPackages(src)) {
		t.Error(err)
	}
}

// TestTargetsMatchTheBuild checks that the Taskfiles build each target with
// buildTags and the target's cgo setting, as load assumes.
func TestTargetsMatchTheBuild(t *testing.T) {
	for _, target := range targets {
		data, err := os.ReadFile(filepath.Join(root, "build", target.goos, "Taskfile.yml"))
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Contains(data, []byte("-tags "+buildTags+"{{")) {
			t.Errorf("build/%s/Taskfile.yml doesn't build with -tags %s", target.goos, buildTags)
		}
	}
}

// licenceFile matches the names of licence files.
var licenceFile = regexp.MustCompile(`(?i)^(licen[cs]e|copying|ofl|notice)`)

// TestLicenceFilesAreListed checks that the page has every licence file in
// the module folders that YourMind links packages from, and at the top of each
// npm package. A module can include another project's package whole, with
// its licence file but without a notice in the code.
func TestLicenceFilesAreListed(t *testing.T) {
	src := testSources(t)
	used := map[string]bool{}
	for _, c := range components {
		walkTexts([]component{c}, func(_ component, x text) {
			path, err := src.path(x, c, src.modules[c.Module])
			if err != nil {
				t.Error(err)
			}
			used[path] = true
		})
	}
	dirs := map[string]bool{}
	for _, p := range src.packages {
		if p.Standard || p.Module == nil || p.Module.Main {
			continue
		}
		// The package's folder, and those above it in its module.
		for dir := p.Dir; strings.HasPrefix(dir, p.Module.Dir); dir = filepath.Dir(dir) {
			dirs[dir] = true
		}
	}
	for _, c := range components {
		if c.Package != "" {
			dirs[src.packageDir(c.Package)] = true
		}
	}
	for _, dir := range sortedKeys(dirs) {
		files, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range files {
			if path := filepath.Join(dir, f.Name()); !f.IsDir() && licenceFile.MatchString(f.Name()) && !used[path] {
				t.Errorf("%s isn't on the page: add it to a component's Texts, then run make acknowledgements", path)
			}
		}
	}
}

func TestFixedTextsAreUsed(t *testing.T) {
	used := map[string]bool{}
	walkTexts(components, func(_ component, x text) {
		if x.From == fixed {
			used[x.File] = true
		}
	})
	files, err := os.ReadDir("texts")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		// Finder leaves a .DS_Store in a folder it shows.
		if !strings.HasPrefix(f.Name(), ".") && !used[f.Name()] {
			t.Errorf("texts/%s isn't used by any component", f.Name())
		}
	}
}

// walkTexts calls fn for each text of each component and part.
func walkTexts(cs []component, fn func(component, text)) {
	for _, c := range cs {
		for _, t := range c.Texts {
			fn(c, t)
		}
		walkTexts(c.Parts, fn)
	}
}

// noticeStart matches where a copyright notice may start: the word
// copyright, as in "Copyright 2009 The Go Authors", "Copyright The Chromium
// Authors", or "SPDX-FileCopyrightText: 2023 Someone"; a copyright sign
// before a year or a name; or "(c)" before a year, or before a name and
// then a year, as in "(c) Lea Anthony 2019-present". A "(c)" with a name
// and no year is too like code and prose, such as "f(c) returns".
var noticeStart = regexp.MustCompile(`(?i)copyright|(©|&copy;)\s*[\pL\d]|\(c\)\s*\d|\(c\)\s+\pL.{0,80}?\b\d{4}\b`)

// notNotice matches, from where the word starts, the uses of copyright that
// aren't notices: in licence texts, such as "copyright notice", "COPYRIGHT
// HOLDERS", and "copyrighted", or the word at the end of a line; and in code,
// as the name of a key or an icon.
var notNotice = regexp.MustCompile(`(?i)^copyright(ed\b|s\b|\s+(notices?|holders?|owners?|statements?|laws?|and|or)\b|\s*\(s\)|,\s*(patent|default as)\b|\s*$|["']|icon\b|\.mjs|\s*[=}])`)

// mayHaveNotice reports whether a line may hold a notice: it's much quicker
// than noticeStart, which the test would otherwise run on every line of the
// standard library's files.
func mayHaveNotice(line string) bool {
	for _, s := range []string{"(c)", "(C)", "©", "&copy;"} {
		if strings.Contains(line, s) {
			return true
		}
	}
	return copyrightWord.MatchString(line)
}

var copyrightWord = regexp.MustCompile(`(?i)copyright`)

// notices returns the copyright notices in a line, each from where it
// starts to where the next one starts, or to 200 bytes at most.
func notices(line string) []string {
	if !mayHaveNotice(line) {
		return nil
	}
	// Markers with nothing but spaces and punctuation between them, as in
	// "Copyright (c) 2009" or "(C) Copyright IBM", start one notice.
	var starts []int
	at := noticeStart.FindAllStringIndex(line, -1)
	for i, m := range at {
		if i == 0 || strings.ContainsFunc(line[at[i-1][1]:m[0]], func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) {
			starts = append(starts, m[0])
		}
	}
	var found []string
	for i, start := range starts {
		end := min(start+200, len(line))
		if i+1 < len(starts) {
			end = min(end, starts[i+1])
		}
		if notice := line[start:end]; !notNotice.MatchString(notice) {
			found = append(found, notice)
		}
	}
	return found
}

// A scanned is a file that TestNoticesAreListed looks for notices in, and
// the component whose holders its notices may name.
type scanned struct {
	path, owner string
}

// builtFrontendFile matches the files in an npm package that a build can
// include. Source maps and type declarations never are.
var builtFrontendFile = regexp.MustCompile(`\.(js|mjs|cjs|css)$`)

// TestNoticesAreListed looks for copyright notices in the third-party files
// that YourMind includes: the files of the standard library's packages and the
// modules' packages that the app links, the folders that components name in
// Scan, and the npm packages that the interface depends on. Each notice's
// holder must be one of those of the component that the file belongs to, or
// of one of its parts, or the notice must be reviewed. A new notice usually
// means that a dependency has taken code from another project, which then
// needs a part of its own.
func TestNoticesAreListed(t *testing.T) {
	src := testSources(t)
	holders := map[string][]*regexp.Regexp{}
	var collect func(name string, cs []component)
	collect = func(name string, cs []component) {
		for _, c := range cs {
			for _, h := range c.Holders {
				holders[name] = append(holders[name], regexp.MustCompile("(?i)"+h))
			}
			collect(name, c.Parts)
		}
	}
	byModule := map[string]string{}
	for _, c := range components {
		collect(c.Name, []component{c})
		if c.Module != "" {
			byModule[c.Module] = c.Name
		}
	}

	var files []scanned
	for _, p := range src.packages {
		var owner string
		switch {
		case p.Standard:
			owner = "Go"
		case p.Module != nil && !p.Module.Main:
			// checkModules reports a module that no component lists.
			owner = byModule[p.Module.Path]
		default:
			continue
		}
		for _, name := range p.files() {
			files = append(files, scanned{filepath.Join(p.Dir, name), owner})
		}
	}
	for _, c := range components {
		m := src.modules[c.Module]
		for _, dir := range c.Scan {
			if m == nil {
				t.Errorf("%s has Scan but no module", c.Name)
				continue
			}
			for _, f := range walkFiles(t, filepath.Join(m.Dir, filepath.FromSlash(dir))) {
				files = append(files, scanned{f, c.Name})
			}
		}
	}
	for _, c := range components {
		// Vite and Rolldown, which are development dependencies, only add a
		// few lines of their own to the interface.
		if c.Package == "" || src.npm[c.Package].Dev {
			continue
		}
		for _, f := range walkFiles(t, src.packageDir(c.Package)) {
			if builtFrontendFile.MatchString(f) {
				files = append(files, scanned{f, c.Name})
			}
		}
	}
	slices.SortFunc(files, func(a, b scanned) int { return strings.Compare(a.path, b.path) })
	files = slices.CompactFunc(files, func(a, b scanned) bool { return a.path == b.path })

	used := make([]bool, len(reviewed))
	for _, f := range files {
		data, err := os.ReadFile(f.path)
		if err != nil {
			t.Fatal(err)
		}
		known := holders[f.owner]
		for l := range strings.SplitSeq(string(data), "\n") {
			for _, notice := range notices(l) {
				if slices.ContainsFunc(known, func(h *regexp.Regexp) bool { return h.MatchString(notice) }) {
					continue
				}
				i := slices.IndexFunc(reviewed, func(r review) bool {
					return regexp.MustCompile("/"+r.File+"$").MatchString(filepath.ToSlash(f.path)) && regexp.MustCompile(r.Holder).MatchString(notice)
				})
				if i >= 0 {
					used[i] = true
					continue
				}
				t.Errorf("%s has a notice that %s doesn't account for: %q. Check what code it covers, and add a part or a holder to the component in components.go, or add it to reviewed with its file and the reason", f.path, f.owner, notice)
			}
		}
	}
	for i, r := range reviewed {
		if !used[i] {
			t.Errorf("reviewed lists %s in %s, which has no such notice: take it out or correct it", r.Holder, r.File)
		}
	}
}

func TestNotices(t *testing.T) {
	tests := []struct {
		line string
		want []string
	}{
		{"// Copyright 2009 The Go Authors. All rights reserved.", []string{"Copyright 2009 The Go Authors. All rights reserved."}},
		{"// Copyright The Chromium Authors", []string{"Copyright The Chromium Authors"}},
		{" * (c) Lea Anthony 2019-present", []string{"(c) Lea Anthony 2019-present"}},
		{"(C) Copyright IBM Corp. 2016", []string{"(C) Copyright IBM Corp. 2016"}},
		{"// SPDX-FileCopyrightText: 2023 Jane Doe", []string{"CopyrightText: 2023 Jane Doe"}},
		{"Copyright: 2020 Foo Ltd", []string{"Copyright: 2020 Foo Ltd"}},
		{"© Bar GmbH", []string{"© Bar GmbH"}},
		{"Copyright &copy; 2021 Baz Inc", []string{"Copyright &copy; 2021 Baz Inc"}},
		{"Copyright (c) 2021 Foo; portions Copyright (c) Bar", []string{"Copyright (c) 2021 Foo; portions ", "Copyright (c) Bar"}},
		{"// (c) Failing all the above, memory for a new chunk is mapped.", nil},
		{"// f(c) returns the same value as c.Err().", nil},
		{"if r == '©' {", nil},
		{"The above copyright notice and this permission notice shall be included", nil},
		{"THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM", nil},
		{"Copyright Holder(s), copyrighted, and Copyright", nil},
		{"if(c)return a;", nil},
		{`	0xa9: "copyright",`, nil},
		{"exports.CopyrightIcon = CircleLetterC;", nil},
		{"export { default as Copyright, default as CopyrightIcon } from './icons/circle-letter-c.mjs';", nil},
	}
	for _, tt := range tests {
		if got := notices(tt.line); !slices.Equal(got, tt.want) {
			t.Errorf("notices(%q) = %q, want %q", tt.line, got, tt.want)
		}
	}
}

// walkFiles returns the files in dir and its subfolders.
func walkFiles(t *testing.T, dir string) []string {
	t.Helper()
	var files []string
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			files = append(files, path)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

func TestCommentBlock(t *testing.T) {
	src := strings.Join([]string{
		"package x",
		"",
		"// Code from somewhere",
		"/*",
		"The MIT License (MIT)",
		"",
		"Copyright (c) 2015 Someone",
		"",
		"THE SOFTWARE.",
		"*/",
		"//     Copyright (C) 1993 by Sun",
		"//",
		"// is preserved.",
		" * BSD 2-Clause License",
		" *  1. Redistributions",
		" * OF THIS SOFTWARE.",
	}, "\n")
	tests := []struct {
		first, last, want string
	}{
		{"The MIT License", "SOFTWARE.", "The MIT License (MIT)\n\nCopyright (c) 2015 Someone\n\nTHE SOFTWARE."},
		{"Copyright (C) 1993", "is preserved.", "Copyright (C) 1993 by Sun\n\nis preserved."},
		{"BSD 2-Clause", "OF THIS SOFTWARE.", "BSD 2-Clause License\n1. Redistributions\nOF THIS SOFTWARE."},
	}
	for _, tt := range tests {
		got, err := commentBlock(src, tt.first, tt.last)
		if err != nil || got != tt.want {
			t.Errorf("commentBlock(%q, %q) = %q, %v; want %q", tt.first, tt.last, got, err, tt.want)
		}
	}
	if _, err := commentBlock(src, "Apache License", "END"); err == nil {
		t.Error("commentBlock found a block that isn't there")
	}
	if _, err := commentBlock(src, "BSD 2-Clause", "The MIT License"); err == nil {
		t.Error("commentBlock found a last line before the first")
	}
}

func TestIDs(t *testing.T) {
	tests := []struct{ name, parent, want string }{
		{"Go", "", "go"},
		{"golang.org/x/net", "", "golang-org-x-net"},
		{"React DOM", "", "react-dom"},
		{"go-ole's GUID code", "wails", "wails-go-ole-s-guid-code"},
	}
	for _, tt := range tests {
		if got := idOf(tt.name, tt.parent); got != tt.want {
			t.Errorf("idOf(%q, %q) = %q, want %q", tt.name, tt.parent, got, tt.want)
		}
	}
	if errs := checkNames(); len(errs) > 0 {
		t.Error(errs)
	}
}

// TestPageLinks checks that the page's only script is Vite's entry, and that
// it links only within itself: its window has no address bar, so a link would
// load another page in its place.
func TestPageLinks(t *testing.T) {
	data, err := os.ReadFile(filepath.Join(root, "frontend", "acknowledgements.html"))
	if err != nil {
		t.Fatal(err)
	}
	page := string(data)
	if n := strings.Count(strings.ToLower(page), "<script"); n != 1 || !strings.Contains(page, pageScript) {
		t.Errorf("the page has %d scripts, want only %s", n, pageScript)
	}
	ids := map[string]bool{}
	for _, m := range regexp.MustCompile(` id="([^"]+)"`).FindAllStringSubmatch(page, -1) {
		if ids[m[1]] {
			t.Errorf("id %q is used twice", m[1])
		}
		ids[m[1]] = true
	}
	for _, m := range regexp.MustCompile(` href="([^"]+)"`).FindAllStringSubmatch(page, -1) {
		if id, ok := strings.CutPrefix(m[1], "#"); !ok || !ids[id] {
			t.Errorf("the page links to %s, which isn't one of its sections", m[1])
		}
	}
}

func TestReadLock(t *testing.T) {
	read := func(packages string) (map[string]npmPackage, error) {
		path := filepath.Join(t.TempDir(), "package-lock.json")
		if err := os.WriteFile(path, []byte(`{"packages": {`+packages+`}}`), 0o644); err != nil {
			t.Fatal(err)
		}
		return readLock(path)
	}
	got, err := read(`"": {"version": "0.0.0"},
		"node_modules/a": {"version": "1.0.0"},
		"node_modules/@s/b": {"version": "2.0.0", "dev": true},
		"node_modules/a/node_modules/@s/b": {"version": "3.0.0"}`)
	want := map[string]npmPackage{"a": {Version: "1.0.0"}, "@s/b": {Version: "3.0.0"}}
	if err != nil || !maps.Equal(got, want) {
		t.Errorf("readLock = %v, %v; want %v", got, err, want)
	}
	if _, err := read(`"node_modules/a": {"version": "1.0.0"}, "node_modules/b/node_modules/a": {"version": "2.0.0"}`); err == nil {
		t.Error("readLock accepted two versions of a package that ships")
	}
}
