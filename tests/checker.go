// Test-only oracle. Each invocation checks in-memory inputs with the
// TypeScript standard library bundled at the pinned revision.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sort"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type project struct {
	Files   map[string]string
	Roots   []string
	Options json.RawMessage
}

func main() {
	var input project
	multi := os.Args[1] == "--program"
	if multi {
		raw, err := io.ReadAll(os.Stdin)
		if err != nil {
			panic(err)
		}
		if err := json.Unmarshal(raw, &input); err != nil {
			panic(err)
		}
	} else {
		text, err := os.ReadFile(os.Args[1])
		if err != nil {
			panic(err)
		}
		input = project{Files: map[string]string{os.Args[2]: string(text)}, Roots: []string{os.Args[2]}, Options: json.RawMessage(os.Args[3])}
	}
	files := make(map[string]string)
	for name, text := range input.Files {
		files["/"+name] = text
	}
	config := map[string]any{"files": input.Roots, "compilerOptions": input.Options}
	encoded, err := json.Marshal(config)
	if err != nil {
		panic(err)
	}
	files["/tsconfig.json"] = string(encoded)
	fs := bundled.WrapFS(vfstest.FromMap(files, tspath.CaseSensitive))
	opts, errs := tsoptions.GetParsedCommandLineOfConfigFile("/tsconfig.json", &core.CompilerOptions{}, nil, tsoptions.NewDefaultParseConfigHost(fs), nil)
	if len(errs) > 0 {
		panic(errs[0].Code())
	}
	ctx := context.Background()
	program, err := compiler.NewProgram(ctx, compiler.ProgramOptions{Config: opts, Host: compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil)})
	if err != nil {
		panic(err)
	}
	program.BindSourceFiles()
	names := input.Roots
	if multi {
		names = nil
		for name := range input.Files {
			if program.GetSourceFile(tspath.RootedFilePathFromNormalized("/"+name)) != nil {
				names = append(names, name)
			}
		}
		sort.Strings(names)
	}
	for _, name := range names {
		if multi && len(names) > 1 {
			encoded, err := json.Marshal(name)
			if err != nil {
				panic(err)
			}
			fmt.Printf("file %s\n", encoded)
		}
		trace(ctx, program, "/"+name)
	}
}

func trace(ctx context.Context, program *compiler.Program, name string) {
	file := program.GetSourceFile(tspath.RootedFilePathFromNormalized(name))
	if file == nil {
		panic(name)
	}
	for _, d := range program.GetSyntacticDiagnostics(ctx, file) {
		fmt.Printf("syntax %d %d %d\n", d.Code(), d.Pos(), d.End())
	}
	for _, d := range program.GetSemanticDiagnostics(ctx, file) {
		fmt.Printf("error %d %d %d\n", d.Code(), d.Pos(), d.End())
	}
	c, done := program.GetTypeChecker(ctx)
	defer done()
	var walk func(*ast.Node) bool
	walk = func(n *ast.Node) bool {
		if n.Kind == ast.KindVariableDeclaration && n.Name().Kind == ast.KindIdentifier {
			name := n.Name()
			label := "declared"
			if n.AsVariableDeclaration().Type == nil {
				label = "inferred"
			}
			fmt.Printf("%s %d %d %s\n", label, scanner.GetTokenPosOfNode(name, file, false), name.End(), c.TypeToString(c.GetTypeAtLocation(name)))
		}
		return n.ForEachChild(walk)
	}
	walk(file.AsNode())
}
