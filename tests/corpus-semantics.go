// Batched differential semantic oracle over the pinned TypeScript 7.1.2 compiler.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/testutil/contentmappertest"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type batchProject struct {
	ID              string            `json:"id"`
	Config          string            `json:"config"`
	NoConfig        bool              `json:"noConfig"`
	Files           map[string]string `json:"files"`
	Links           map[string]string `json:"links"`
	IgnoreCase      bool              `json:"ignoreCase"`
	RunExternalCode bool              `json:"runExternalCode"`
}

type fileTrace struct {
	Diagnostics []string `json:"diagnostics"`
	Types       []string `json:"types"`
}

type batchResult struct {
	ID    string `json:"id"`
	Error string `json:"error,omitempty"`
	// Files has the codes of configuration, program and global errors under "".
	Files map[string]fileTrace `json:"files,omitempty"`
}

func checkOne(input batchProject) (res batchResult) {
	res.ID = input.ID
	defer func() {
		if r := recover(); r != nil {
			res.Error = fmt.Sprintf("panic: %v", r)
			res.Files = nil
		}
	}()
	entries := make(map[string]any, len(input.Files)+len(input.Links))
	for name, text := range input.Files {
		entries[name] = text
	}
	for link, target := range input.Links {
		entries[link] = vfstest.Symlink(target)
	}
	sensitivity := tspath.CaseSensitive
	if input.IgnoreCase {
		sensitivity = tspath.CaseInsensitive
	}
	fs := bundled.WrapFS(vfstest.FromMap(entries, sensitivity))
	existing := &core.CompilerOptions{}
	if input.RunExternalCode {
		existing.RunExternalCode = core.TSTrue
	}
	config, errs := tsoptions.GetParsedCommandLineOfConfigFile(tspath.RootedFilePathFromNormalized(input.Config), existing, nil, tsoptions.NewDefaultParseConfigHost(fs), nil)
	if config == nil {
		res.Error = fmt.Sprintf("no configuration: %v", errs)
		return res
	}
	// Upstream compiles a fixture without a tsconfig as if its files and options
	// were given on the command line, which changes how some paths are resolved.
	if input.NoConfig {
		options := config.CompilerOptions().Clone()
		options.ConfigFilePath = ""
		config = tsoptions.NewParsedCommandLine(options, config.FileNames(), nil, config.BaseDirectory(), sensitivity)
	}
	ctx := context.Background()
	// The mapper upstream's own tests use runs inside this process.
	var mappers contentmapper.Project
	if input.RunExternalCode && len(config.ContentMappers()) > 0 {
		host := contentmapper.NewHost(ctx, contentmappertest.NewSpawner(), locale.Default)
		defer host.Close()
		mappers = host.Project(contentmapper.ProjectSpec{
			ConfigFileName: config.ConfigName(), Mappers: config.ContentMappers(), CompilerOptions: config.CompilerOptions(),
		})
		defer mappers.Close()
	}
	program, err := compiler.NewProgram(ctx, compiler.ProgramOptions{Config: config, Host: compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, mappers)})
	if err != nil {
		res.Error = err.Error()
		return res
	}
	program.BindSourceFiles()
	res.Files = make(map[string]fileTrace)
	var files []*ast.SourceFile
	for _, file := range program.GetSourceFiles() {
		name := file.FileName().AsString()
		if _, ok := input.Files[name]; !ok || strings.HasPrefix(name, "/.lib/") {
			continue
		}
		files = append(files, file)
		var diags []string
		for _, d := range program.GetSyntacticDiagnostics(ctx, file) {
			diags = append(diags, fmt.Sprintf("syntax %d %d %d", d.Code(), d.Pos(), d.End()))
		}
		for _, d := range program.GetSemanticDiagnostics(ctx, file) {
			diags = append(diags, fmt.Sprintf("error %d %d %d", d.Code(), d.Pos(), d.End()))
		}
		// Upstream also expects the diagnostics of writing declarations. Compare
		// those of isolatedDeclarations, which tsb reports while checking.
		if options := program.Options(); options.IsolatedDeclarations.IsTrue() && options.GetEmitDeclarations() {
			for _, d := range program.GetDeclarationDiagnostics(ctx, file) {
				diags = append(diags, fmt.Sprintf("error %d %d %d", d.Code(), d.Pos(), d.End()))
			}
		}
		sort.Strings(diags)
		res.Files[name] = fileTrace{Diagnostics: diags}
	}
	// These have no position without a tsconfig.json, where upstream takes the
	// options from the fixture itself, so compare their codes only.
	var global []string
	for _, d := range compiler.SortAndDeduplicateDiagnostics(slices.Concat(
		program.GetConfigFileParsingDiagnostics(), program.GetProgramDiagnostics(), program.GetGlobalDiagnostics(ctx),
	)) {
		global = append(global, fmt.Sprintf("error %d", d.Code()))
	}
	if len(global) > 0 {
		sort.Strings(global)
		res.Files[""] = fileTrace{Diagnostics: global}
	}
	// Asking for a type can add errors that have no file, so do it last.
	for _, file := range files {
		c, done := program.GetTypeCheckerForFile(ctx, file)
		var types []string
		var walk func(*ast.Node) bool
		walk = func(n *ast.Node) bool {
			if n.Kind == ast.KindVariableDeclaration && n.Name().Kind == ast.KindIdentifier {
				id := n.Name()
				label := "declared"
				if n.AsVariableDeclaration().Type == nil {
					label = "inferred"
				}
				types = append(types, fmt.Sprintf("%s %d %d %s", label, scanner.GetTokenPosOfNode(id, file, false), id.End(), c.TypeToString(c.GetTypeAtLocation(id))))
			}
			return n.ForEachChild(walk)
		}
		walk(file.AsNode())
		sort.Strings(types)
		name := file.FileName().AsString()
		res.Files[name] = fileTrace{Diagnostics: res.Files[name].Diagnostics, Types: types}
		done()
	}
	return res
}

func main() {
	raw, err := io.ReadAll(os.Stdin)
	if err != nil {
		panic(err)
	}
	var batch []batchProject
	if err := json.Unmarshal(raw, &batch); err != nil {
		panic(err)
	}
	results := make([]batchResult, len(batch))
	workers := runtime.NumCPU()
	if workers > len(batch) && len(batch) > 0 {
		workers = len(batch)
	}
	jobs := make(chan int, len(batch))
	for i := range batch {
		jobs <- i
	}
	close(jobs)
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				results[idx] = checkOne(batch[idx])
			}
		}()
	}
	wg.Wait()
	out := json.NewEncoder(os.Stdout)
	for _, r := range results {
		if err := out.Encode(r); err != nil {
			panic(err)
		}
	}
}
