// Benchmark adapter for the pinned TypeScript compiler. Run inside its module.
package main

import (
	"context"
	"fmt"
	"os"
	"runtime"
	"strconv"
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
func programOptions(text string) compiler.ProgramOptions {
	fs := bundled.WrapFS(vfstest.FromMap(map[string]string{
		"/input.ts":      text,
		"/tsconfig.json": `{"files":["input.ts"],"compilerOptions":{"strict":true,"target":"es2015","skipLibCheck":true}}`,
	}, tspath.CaseSensitive))
	opts, errs := tsoptions.GetParsedCommandLineOfConfigFile("/tsconfig.json", &core.CompilerOptions{}, nil, tsoptions.NewDefaultParseConfigHost(fs), nil)
	if len(errs) != 0 {
		panic(errs[0].Code())
	}
	return compiler.ProgramOptions{Config: opts, Host: compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil)}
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
	case "check", "analyze":
		ctx := context.Background()
		options := programOptions(text)
		runtime.ReadMemStats(&before)
		start := time.Now()
		p := program(ctx, options)
		file := p.GetSourceFile("/input.ts")
		if phase == "check" {
			runtime.ReadMemStats(&before)
			start = time.Now()
		}
		diagnostics := p.GetSemanticDiagnostics(ctx, file)
		result.elapsed = time.Since(start)
		result.count = len(diagnostics)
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
