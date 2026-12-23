// Test-only oracle. Each invocation checks one in-memory file with the
// TypeScript standard library bundled at the pinned revision.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

func main() {
	text, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	name := "/" + os.Args[2]
	config := map[string]any{"files": []string{name}, "compilerOptions": json.RawMessage(os.Args[3])}
	encoded, err := json.Marshal(config)
	if err != nil {
		panic(err)
	}
	fs := bundled.WrapFS(vfstest.FromMap(map[string]string{name: string(text), "/tsconfig.json": string(encoded)}, tspath.CaseSensitive))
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
