// Turn a fixture into the project that upstream's own runner compiles. This
// file is built inside upstream's testrunner package, so the parsing, the
// configurations and the list of skipped tests are upstream's, not copies.
package testrunner

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/testutil/harnessutil"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

type Project struct {
	ID string `json:"id"`
	// Config is the path of the generated tsconfig among Files.
	Config string `json:"config,omitempty"`
	// NoConfig says that the fixture has no tsconfig of its own.
	NoConfig bool              `json:"noConfig,omitempty"`
	Files    map[string]string `json:"files,omitempty"`
	Links    map[string]string `json:"links,omitempty"`
	LibFiles []string          `json:"libFiles,omitempty"`
	// Configuration names the variation, as upstream names it.
	Configuration string `json:"configuration,omitempty"`
	// Skipped says why upstream does not run the fixture.
	Skipped         string `json:"skipped,omitempty"`
	IgnoreCase      bool   `json:"ignoreCase,omitempty"`
	RunExternalCode bool   `json:"runExternalCode,omitempty"`
	Error           string `json:"error,omitempty"`
}

// Upstream's helpers report a problem through testing.T, which ends the
// goroutine. Report instead whether the call returned.
func completes(call func(t *testing.T)) (ok bool) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer func() { _ = recover() }()
		call(new(testing.T))
		ok = true
	}()
	<-done
	return ok
}

func optionDeclaration(name string) *tsoptions.CommandLineOption {
	return core.Find(tsoptions.OptionsDeclarations, func(option *tsoptions.CommandLineOption) bool {
		return strings.EqualFold(option.Name, name) && !option.IsCommandLineOnly
	})
}

// Write a directive's value as a tsconfig would. Values the option does not
// accept are kept, for the compilers to report.
func configValue(option *tsoptions.CommandLineOption, value string, cwd tspath.RootedDirectoryPath) any {
	switch option.Kind {
	case tsoptions.CommandLineOptionTypeBoolean:
		return strings.EqualFold(value, "true")
	case tsoptions.CommandLineOptionTypeNumber:
		return json.Number(value)
	case tsoptions.CommandLineOptionTypeList, tsoptions.CommandLineOptionTypeListOrElement:
		items := []string{}
		for item := range strings.SplitSeq(value, ",") {
			if item = strings.TrimSpace(item); item == "" {
				continue
			}
			if option.Elements().PathKind.IsRooted() {
				item = tspath.GetNormalizedAbsolutePath(item, cwd)
			}
			items = append(items, item)
		}
		return items
	case tsoptions.CommandLineOptionTypeString:
		if option.PathKind.IsRooted() {
			return tspath.GetNormalizedAbsolutePath(value, cwd)
		}
	}
	return value
}

// List the configurations upstream runs, sorted because upstream lists them in
// the random order of a Go map.
func configurations(settings rawCompilerSettings) (list []*harnessutil.NamedTestConfiguration, ok bool) {
	ok = completes(func(t *testing.T) {
		list = harnessutil.GetFileBasedTestConfigurations(t, settings, compilerTestVaryBy)
	})
	if len(list) == 0 {
		// Upstream refuses to vary by a value it does not support. Use the last
		// value of each option.
		last := make(harnessutil.TestConfiguration, len(settings))
		for name, value := range settings {
			last[name] = value
			if compilerTestVaryBy.Has(name) {
				last[name] = strings.TrimSpace(value[strings.LastIndex(value, ",")+1:])
			}
		}
		list = []*harnessutil.NamedTestConfiguration{{Config: last}}
	}
	slices.SortFunc(list, func(a, b *harnessutil.NamedTestConfiguration) int { return strings.Compare(a.Name, b.Name) })
	return list, ok
}

// NewProjects makes one project for each configuration of a fixture. Some
// configurations only change how upstream's runner checks, such as checkOrder.
// Their projects are the same, so only the first is kept. Configurations that
// upstream skips are kept only for a fixture that has no others.
func NewProjects(path string, source string) (projects []Project) {
	defer func() {
		if caught := recover(); caught != nil {
			projects = []Project{{ID: path, Error: fmt.Sprint(caught)}}
		}
	}()
	source = strings.TrimPrefix(source, "\ufeff")
	list, ok := configurations(extractCompilerSettings(source))
	seen := make(map[string]bool, len(list))
	for _, configuration := range list {
		project := newProject(path, source, configuration.Config, ok)
		encoded, err := json.Marshal(project)
		if err != nil {
			panic(err)
		}
		if seen[string(encoded)] {
			continue
		}
		seen[string(encoded)] = true
		project.Configuration = configuration.Name
		projects = append(projects, project)
	}
	if run := core.Filter(projects, func(project Project) bool { return project.Skipped == "" }); len(run) > 0 {
		return run
	}
	return projects
}

func newProject(path string, source string, configuration harnessutil.TestConfiguration, supported bool) (project Project) {
	project.ID = path
	defer func() {
		if caught := recover(); caught != nil {
			project = Project{ID: path, Error: fmt.Sprint(caught)}
		}
	}()
	cwd := srcFolder
	if name := configuration["currentdirectory"]; name != "" {
		cwd = tspath.ToRootedDirectoryPath(name, srcFolder)
	}
	content := makeUnitsFromTest(source, path, configuration)
	supported = supported && completes(func(t *testing.T) {
		options := &core.CompilerOptions{}
		if content.tsConfig != nil {
			options = content.tsConfig.ParsedConfig.CompilerOptions.Clone()
		}
		harnessutil.SetOptionsFromTestConfig(t, configuration, options, &harnessutil.HarnessOptions{}, cwd, false)
		harnessutil.SkipUnsupportedCompilerOptions(t, options)
	})
	if slices.Contains(skippedTests, tspath.GetBaseFileName(path)) {
		project.Skipped = "on upstream's skip list"
	} else if !supported {
		project.Skipped = "options upstream does not support"
	}

	project.Files = make(map[string]string, len(content.testUnitData)+2)
	project.Links = make(map[string]string, len(content.symlinks))
	for link, target := range content.symlinks {
		project.Links[tspath.GetNormalizedAbsolutePath(link, cwd)] = tspath.GetNormalizedAbsolutePath(target, cwd)
	}
	project.IgnoreCase = strings.EqualFold(configuration["usecasesensitivefilenames"], "false")
	project.RunExternalCode = strings.EqualFold(configuration["runexternalcode"], "true")

	units := content.testUnitData
	for _, unit := range units {
		project.Files[tspath.ToRootedFilePath(unit.name, cwd).AsString()] = unit.content
	}
	config := map[string]any{"include": []string{}}
	configDirectory := cwd
	// The virtual file systems cannot mix Windows and POSIX paths.
	if first := tspath.ToRootedFilePath(units[0].name, cwd).AsString(); first[0] != '/' {
		configDirectory = tspath.RootedDirectoryPathFromAbsolute(first[:len("C:/")])
	}
	if content.tsConfig != nil {
		original := tspath.ToRootedFilePath(content.tsConfigFileUnitData.name, cwd)
		project.Files[original.AsString()] = content.tsConfigFileUnitData.content
		configDirectory = original.Directory()
		config["extends"] = original.AsString()
		if references := content.tsConfig.ProjectReferences(); len(references) > 0 {
			config["references"] = core.Map(references, func(reference *core.ProjectReference) map[string]any {
				return map[string]any{"path": reference.Path, "circular": reference.Circular}
			})
		}
	}

	last := units[len(units)-1]
	onlyLast := content.tsConfig == nil && (configuration["noimplicitreferences"] != "" ||
		strings.Contains(last.content, requireStr) || referencesRegex.MatchString(last.content))
	roots := []string{}
	mentionsLib := false
	for i, unit := range units {
		file := tspath.ToRootedFilePath(unit.name, cwd)
		if onlyLast && i != len(units)-1 ||
			content.tsConfig != nil && !slices.Contains(content.tsConfig.ParsedConfig.FileNames, file) {
			continue
		}
		mentionsLib = mentionsLib || strings.Contains(unit.content, "/.lib/")
		if file.ExtensionIs(tspath.ExtensionJson) || file.ExtensionIs(tspath.ExtensionTsBuildInfo) || slices.Contains(roots, file.AsString()) {
			continue
		}
		roots = append(roots, file.AsString())
	}
	for _, lib := range strings.Split(configuration["libfiles"], ",") {
		if lib = strings.TrimSpace(lib); lib == "" || lib == "lib.d.ts" && !strings.EqualFold(configuration["nolib"], "true") {
			continue
		}
		roots = append(roots, "/.lib/"+lib)
		mentionsLib = true
	}
	if mentionsLib {
		project.LibFiles = []string{"react.d.ts", "react16.d.ts", "react18/global.d.ts", "react18/react18.d.ts"}
	}
	config["files"] = roots
	project.NoConfig = content.tsConfig == nil

	// Upstream turns on skipDefaultLibCheck unless the fixture sets it.
	options := map[string]any{"noErrorTruncation": true}
	if content.tsConfig == nil || content.tsConfig.ParsedConfig.CompilerOptions.SkipDefaultLibCheck == core.TSUnknown {
		options["skipDefaultLibCheck"] = true
	}
	for name, value := range configuration {
		if option := optionDeclaration(name); option != nil {
			options[option.Name] = configValue(option, value, cwd)
		}
	}
	// Neither compiler can write what upstream refuses, but both can check it.
	if project.Skipped != "" {
		options["noEmit"] = true
	}
	config["compilerOptions"] = options
	encoded, err := json.Marshal(config)
	if err != nil {
		panic(err)
	}
	project.Config = configDirectory.ResolveFile("tsconfig.fixture.json").AsString()
	project.Files[project.Config] = string(encoded)
	return project
}
