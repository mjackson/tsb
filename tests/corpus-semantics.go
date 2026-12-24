// Batched differential semantic oracle over the pinned TypeScript 7.1.2 compiler.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"runtime"
	"sort"
	"sync"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type batchProject struct {
	ID      string            `json:"id"`
	Files   map[string]string `json:"files"`
	Roots   []string          `json:"roots"`
	Options json.RawMessage   `json:"options"`
}

type fileTrace struct {
	Diagnostics []string `json:"diagnostics"`
	Types       []string `json:"types"`
}

type batchResult struct {
	ID          string               `json:"id"`
	ConfigError string               `json:"configError,omitempty"`
	Files       map[string]fileTrace `json:"files,omitempty"`
}

func checkOne(input batchProject) (res batchResult) {
	res.ID = input.ID
	defer func() {
		if r := recover(); r != nil {
			res.ConfigError = fmt.Sprintf("panic: %v", r)
			res.Files = nil
		}
	}()
	files := make(map[string]string, len(input.Files)+1)
	for name, text := range input.Files {
		files["/"+name] = text
	}
	config := map[string]any{"files": input.Roots, "compilerOptions": input.Options}
	encoded, err := json.Marshal(config)
	if err != nil {
		res.ConfigError = err.Error()
		return res
	}
	files["/tsconfig.json"] = string(encoded)
	fs := bundled.WrapFS(vfstest.FromMap(files, tspath.CaseSensitive))
	opts, errs := tsoptions.GetParsedCommandLineOfConfigFile("/tsconfig.json", &core.CompilerOptions{}, nil, tsoptions.NewDefaultParseConfigHost(fs), nil)
	if len(errs) > 0 {
		res.ConfigError = fmt.Sprintf("TS%d", errs[0].Code())
		return res
	}
	ctx := context.Background()
	program, err := compiler.NewProgram(ctx, compiler.ProgramOptions{Config: opts, Host: compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil)})
	if err != nil {
		res.ConfigError = err.Error()
		return res
	}
	program.BindSourceFiles()
	res.Files = make(map[string]fileTrace, len(input.Roots))
	c, done := program.GetTypeChecker(ctx)
	defer done()
	for _, name := range input.Roots {
		file := program.GetSourceFile(tspath.RootedFilePathFromNormalized("/" + name))
		if file == nil {
			continue
		}
		var diags []string
		for _, d := range program.GetSyntacticDiagnostics(ctx, file) {
			diags = append(diags, fmt.Sprintf("syntax %d %d %d", d.Code(), d.Pos(), d.End()))
		}
		for _, d := range program.GetSemanticDiagnostics(ctx, file) {
			diags = append(diags, fmt.Sprintf("error %d %d %d", d.Code(), d.Pos(), d.End()))
		}
		sort.Strings(diags)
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
		res.Files[name] = fileTrace{Diagnostics: diags, Types: types}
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
