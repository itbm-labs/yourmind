package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

// buildTags are the tags that the Taskfiles build a release with.
const buildTags = "production"

// A target is a platform that build/<goos>/Taskfile.yml builds YourMind for.
type target struct {
	goos, name, cgo string
}

// targets are the platforms that the page covers, each for both archs. The
// experimental purego backend, which only EXTRA_TAGS=purego builds, isn't one
// of them.
var (
	targets = []target{
		{goos: "darwin", name: "macOS", cgo: "1"},
		{goos: "windows", name: "Windows", cgo: "0"},
		{goos: "linux", name: "Linux", cgo: "1"},
	}
	archs = []string{"amd64", "arm64"}
)

// sources are what the page is made from.
type sources struct {
	// root is the repository's root, and goroot the Go toolchain's folder.
	root, goroot string
	// packages are the Go packages that any of the builds links, by import
	// path.
	packages map[string]*goPackage
	// modules are the third-party modules that any of the builds links, by
	// path.
	modules map[string]*goModule
	// npm are the packages in frontend/package-lock.json, by name.
	npm map[string]npmPackage
}

// A goPackage is the part of go list's output that the page needs.
type goPackage struct {
	ImportPath string
	Dir        string
	Standard   bool
	Module     *goModule
	GoFiles    []string
	CgoFiles   []string
	CFiles     []string
	CXXFiles   []string
	MFiles     []string
	HFiles     []string
	SFiles     []string
	SysoFiles  []string
	EmbedFiles []string
}

// fileLists returns the lists of files that the build compiles or embeds.
func (p *goPackage) fileLists() []*[]string {
	return []*[]string{&p.GoFiles, &p.CgoFiles, &p.CFiles, &p.CXXFiles, &p.MFiles, &p.HFiles, &p.SFiles, &p.SysoFiles, &p.EmbedFiles}
}

// files returns the package's files that the build compiles or embeds.
func (p *goPackage) files() []string {
	var all []string
	for _, names := range p.fileLists() {
		all = append(all, *names...)
	}
	return all
}

// merge adds the files of another target's build of the package.
func (p *goPackage) merge(o *goPackage) {
	from := o.fileLists()
	for i, to := range p.fileLists() {
		for _, n := range *from[i] {
			if !slices.Contains(*to, n) {
				*to = append(*to, n)
			}
		}
	}
}

// A goModule is a module as go list reports it.
type goModule struct {
	Path    string
	Version string
	Dir     string
	Main    bool
	// platforms are the names of the targets that link the module.
	platforms []string
}

// An npmPackage is a package in frontend/package-lock.json.
type npmPackage struct {
	Version string
	// Dev is whether only devDependencies need the package.
	Dev bool
}

// load gathers the sources for the repository at root.
func load(root string) (*sources, error) {
	src := &sources{root: root, packages: map[string]*goPackage{}, modules: map[string]*goModule{}}
	out, err := goCommand(root, nil, "env", "GOROOT")
	if err != nil {
		return nil, err
	}
	src.goroot = strings.TrimSpace(string(out))
	for _, t := range targets {
		for _, arch := range archs {
			if err := src.list(t, arch); err != nil {
				return nil, err
			}
		}
	}
	src.npm, err = readLock(filepath.Join(root, "frontend", "package-lock.json"))
	if err != nil {
		return nil, err
	}
	return src, nil
}

// list adds the packages that YourMind links for a target and architecture.
func (src *sources) list(t target, arch string) error {
	env := []string{"CGO_ENABLED=" + t.cgo, "GOOS=" + t.goos, "GOARCH=" + arch, "GOFLAGS=", "GOWORK=off"}
	out, err := goCommand(src.root, env, "list", "-deps", "-json", "-tags", buildTags, ".")
	if err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(out))
	for {
		var p goPackage
		if err := dec.Decode(&p); errors.Is(err, io.EOF) {
			return nil
		} else if err != nil {
			return fmt.Errorf("reading go list's output: %w", err)
		}
		if old := src.packages[p.ImportPath]; old != nil {
			// Each target can compile different files of a package.
			old.merge(&p)
		} else {
			src.packages[p.ImportPath] = &p
		}
		if p.Module == nil || p.Module.Main {
			continue
		}
		m := src.modules[p.Module.Path]
		if m == nil {
			m = p.Module
			src.modules[m.Path] = m
		}
		if !slices.Contains(m.platforms, t.name) {
			m.platforms = append(m.platforms, t.name)
		}
	}
}

// goCommand runs the go command in dir, with env added to the environment,
// and returns its standard output.
func goCommand(dir string, env []string, args ...string) ([]byte, error) {
	cmd := exec.Command("go", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), env...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("go %s: %w\n%s", strings.Join(args, " "), err, stderr.String())
	}
	return out, nil
}

// readLock reads the packages in an npm lock file. It fails if the lock has
// two versions of a package that ships, since the page can only name one.
func readLock(path string) (map[string]npmPackage, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var lock struct {
		Packages map[string]npmPackage
	}
	if err := json.Unmarshal(data, &lock); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	pkgs := map[string]npmPackage{}
	for _, key := range sortedKeys(lock.Packages) {
		// A key is a folder, such as node_modules/a/node_modules/b, or
		// empty for the frontend itself.
		const folder = "node_modules/"
		i := strings.LastIndex(key, folder)
		if i < 0 {
			continue
		}
		name, p := key[i+len(folder):], lock.Packages[key]
		old, seen := pkgs[name]
		if seen && !p.Dev && !old.Dev && p.Version != old.Version {
			return nil, fmt.Errorf("%s has %s %s and %s: the page can only name one", path, name, old.Version, p.Version)
		}
		// The first key is the top-level folder, which holds the version
		// that the page names, unless only the nested one ships.
		if !seen || (old.Dev && !p.Dev) {
			pkgs[name] = p
		}
	}
	if len(pkgs) == 0 {
		return nil, fmt.Errorf("%s lists no packages", path)
	}
	return pkgs, nil
}

// packageDir returns an npm package's folder.
func (src *sources) packageDir(name string) string {
	return filepath.Join(src.root, "frontend", "node_modules", filepath.FromSlash(name))
}

// checkInstalled reports an npm package on the page that isn't installed in
// frontend/node_modules at the lock file's version, so that its texts would
// be missing or another version's.
func checkInstalled(src *sources) []error {
	var errs []error
	for _, c := range components {
		want, ok := src.npm[c.Package]
		if c.Package == "" || !ok {
			continue
		}
		var got struct{ Version string }
		data, err := os.ReadFile(filepath.Join(src.packageDir(c.Package), "package.json"))
		if err == nil {
			err = json.Unmarshal(data, &got)
		}
		if err == nil && got.Version != want.Version {
			err = fmt.Errorf("version %s is installed", got.Version)
		}
		if err != nil {
			errs = append(errs, fmt.Errorf("frontend/node_modules doesn't have %s %s: run npm ci in frontend: %w", c.Package, want.Version, err))
		}
	}
	return errs
}

// path returns the file that a text names, for component c, or for a part,
// its component, whose module is m (or nil).
func (src *sources) path(t text, c component, m *goModule) (string, error) {
	var dir string
	switch t.From {
	case module:
		if m == nil {
			return "", fmt.Errorf("%s: there's no module to take it from", t.File)
		}
		dir = m.Dir
	case goroot:
		dir = src.goroot
	case npm:
		if c.Package == "" {
			return "", fmt.Errorf("%s: there's no npm package to take it from", t.File)
		}
		dir = src.packageDir(c.Package)
	case fixed:
		dir = filepath.Join(src.root, "build", "acknowledgements", "texts")
	}
	return filepath.Join(dir, filepath.FromSlash(t.File)), nil
}
