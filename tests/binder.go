// Inspect only the file-local binding pass. No checker or standard library.
package main

import (
	"bufio"
	"fmt"
	"os"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/binder"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

func nodeID(n *ast.Node) string {
	return fmt.Sprintf("%s:%d:%d", strings.TrimPrefix(n.Kind.String(), "Kind"), n.Pos(), n.End())
}

func main() {
	data, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	name := tspath.RootedFilePathFromNormalized("/" + os.Args[2])
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: name, PathKey: tspath.PathKey(name)}, string(data), core.GetScriptKindFromFileName(name))
	binder.BindSourceFile(file)
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	table := func(owner *ast.Node, kind string, symbols ast.SymbolTable) {
		if symbols == nil {
			return
		}
		for key, s := range symbols.All() {
			// Internal names use a non-UTF-8 prefix. Private names also contain
			// a compiler-specific class ID, redundant with the table owner.
			if strings.HasPrefix(key, "\xfe#") {
				if _, tail, ok := strings.Cut(key, "@"); ok {
					key = "\xfe" + tail
				}
			}
			if strings.HasPrefix(key, "@") {
				key = "@" + key
			}
			key = strings.ReplaceAll(key, "\xfe", "@")
			fmt.Fprintf(out, "%s %s %q %d", nodeID(owner), kind, key, s.Flags())
			for _, d := range s.Declarations() {
				fmt.Fprint(out, " ", nodeID(d))
			}
			fmt.Fprintln(out)
		}
	}
	seen := map[*ast.Symbol]bool{}
	var visit func(*ast.Node) bool
	visit = func(n *ast.Node) bool {
		table(n, "local", n.Locals())
		if s := n.Symbol(); s != nil && !seen[s] {
			seen[s] = true
			table(n, "member", s.Members())
			table(n, "export", s.Exports())
		}
		return n.ForEachChild(visit)
	}
	visit(file.AsNode())
	for _, d := range file.BindDiagnostics() {
		fmt.Fprintf(out, "error %d %d %d\n", d.Code(), d.Pos(), d.End())
	}
}
