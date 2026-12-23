// Benchmark adapter for the pinned TypeScript compiler. Run inside its module.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/binder"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type sample struct {
	elapsed            time.Duration
	bytes, allocations uint64
	count              int
}

func parse(text string) *ast.SourceFile {
	return parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: "/input.ts", PathKey: "/input.ts"}, text, core.ScriptKindTS)
}

// Build a fresh program for each check so no previous result can be cached.
func programOptions(text string, multi bool) (compiler.ProgramOptions, []string, int) {
	files := map[string]string{}
	var paths []string
	var expected int
	if multi {
		var inputs [][2]string
		if err := json.Unmarshal([]byte(text), &inputs); err != nil {
			panic(err)
		}
		roots := []string{"main.ts"}
		for _, pair := range inputs {
			name := "/" + pair[0]
			files[name] = pair[1]
			if strings.HasPrefix(pair[0], "lib.") && strings.HasSuffix(pair[0], ".d.ts") {
				roots = append(roots, pair[0])
			} else {
				paths = append(paths, name)
			}
		}
		if len(roots) > 1 {
			expected = len(inputs)
		}
		// When explicit standard sources are supplied, use those exact
		// files as roots and disable automatic default library selection.
		config := map[string]any{
			"files": roots,
			"compilerOptions": map[string]any{
				"strict": true, "target": "es2015", "module": "esnext",
				"moduleResolution": "bundler", "moduleDetection": "legacy",
				"skipLibCheck": true, "noLib": len(roots) > 1,
			},
		}
		data, err := json.Marshal(config)
		if err != nil {
			panic(err)
		}
		files["/tsconfig.json"] = string(data)
	} else {
		paths = []string{"/input.ts"}
		files["/input.ts"] = text
		files["/tsconfig.json"] = `{"files":["input.ts"],"compilerOptions":{"strict":true,"target":"es2015","skipLibCheck":true}}`
	}
	fs := bundled.WrapFS(vfstest.FromMap(files, tspath.CaseSensitive))
	opts, errs := tsoptions.GetParsedCommandLineOfConfigFile("/tsconfig.json", &core.CompilerOptions{}, nil, tsoptions.NewDefaultParseConfigHost(fs), nil)
	if len(errs) != 0 {
		panic(errs[0].Code())
	}
	return compiler.ProgramOptions{Config: opts, Host: compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil)}, paths, expected
}

func program(ctx context.Context, options compiler.ProgramOptions) *compiler.Program {
	p, err := compiler.NewProgram(ctx, options)
	if err != nil {
		panic(err)
	}
	p.BindSourceFiles()
	return p
}

func measure(phase, text string) (result sample) {
	var before, after runtime.MemStats
	switch phase {
	case "scan":
		runtime.ReadMemStats(&before)
		start := time.Now()
		s := scanner.NewScanner()
		s.SetText(text)
		count := 0
		for s.Scan() != ast.KindEndOfFile {
			count++
		}
		result.elapsed = time.Since(start)
		result.count = count
		runtime.KeepAlive(s)
	case "parse":
		runtime.ReadMemStats(&before)
		start := time.Now()
		file := parse(text)
		result.elapsed = time.Since(start)
		result.count = len(file.Statements.Nodes) + 1 // include EOF
		runtime.KeepAlive(file)
	case "bind":
		// BindSourceFile is memoized on the syntax tree. Never bind it twice.
		file := parse(text)
		runtime.ReadMemStats(&before)
		start := time.Now()
		binder.BindSourceFile(file)
		result.elapsed = time.Since(start)
		result.count = len(file.BindDiagnostics())
		runtime.KeepAlive(file)
	case "check", "analyze", "linked", "project":
		ctx := context.Background()
		options, paths, expected := programOptions(text, phase == "linked" || phase == "project")
		runtime.ReadMemStats(&before)
		start := time.Now()
		p := program(ctx, options)
		sources := make([]*ast.SourceFile, len(paths))
		for i, path := range paths {
			sources[i] = p.GetSourceFile(tspath.RootedFilePathFromNormalized(path))
			if sources[i] == nil {
				panic(path)
			}
		}
		if phase == "check" || phase == "linked" {
			runtime.ReadMemStats(&before)
			start = time.Now()
		}
		for _, file := range sources {
			result.count += len(p.GetSemanticDiagnostics(ctx, file))
		}
		result.elapsed = time.Since(start)
		if expected != 0 && len(p.SourceFiles()) != expected {
			panic(fmt.Sprintf("unexpected source count: %d, expected %d", len(p.SourceFiles()), expected))
		}
		runtime.KeepAlive(p)
	default:
		panic("unknown phase")
	}
	runtime.ReadMemStats(&after)
	result.bytes = after.TotalAlloc - before.TotalAlloc
	result.allocations = after.Mallocs - before.Mallocs
	return result
}

func main() {
	data, err := os.ReadFile(os.Args[2])
	if err != nil {
		panic(err)
	}
	text := string(data)
	n, err := strconv.Atoi(os.Args[3])
	if err != nil {
		panic(err)
	}
	samples := make([]sample, n)
	for i := range samples {
		samples[i] = measure(os.Args[1], text)
	}
	for _, s := range samples {
		fmt.Println(s.elapsed.Nanoseconds(), s.bytes, s.allocations, s.count)
	}
}
