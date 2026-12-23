// Test adapter built inside the pinned tsc module. Only parser diagnostics are included.
package main

import (
	"bufio"
	"fmt"
	"os"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// These operators and declaration flags are fields rather than child tokens.
func operator(n *ast.Node) string {
	switch n.Kind {
	case ast.KindPrefixUnaryExpression:
		return scanner.TokenToString(n.AsPrefixUnaryExpression().Operator)
	case ast.KindPostfixUnaryExpression:
		return scanner.TokenToString(n.AsPostfixUnaryExpression().Operator)
	case ast.KindHeritageClause:
		return scanner.TokenToString(n.AsHeritageClause().Token)
	case ast.KindTypeOperator:
		return scanner.TokenToString(n.AsTypeOperatorNode().Operator)
	case ast.KindVariableDeclarationList:
		if n.Flags&ast.NodeFlagsConst != 0 {
			return "const"
		}
		if n.Flags&ast.NodeFlagsLet != 0 {
			return "let"
		}
		return "var"
	case ast.KindVariableDeclaration:
		if n.AsVariableDeclaration().Initializer != nil {
			return "="
		}
	}
	return ""
}

func main() {
	data, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	name := tspath.RootedFilePathFromNormalized("/" + os.Args[2])
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: name, PathKey: tspath.PathKey(name)}, string(data), core.GetScriptKindFromFileName(name))
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	var visit func(*ast.Node, int)
	visit = func(n *ast.Node, depth int) {
		fmt.Fprintf(out, "%d %s %d %d", depth, strings.TrimPrefix(n.Kind.String(), "Kind"), n.Pos(), n.End())
		if op := operator(n); op != "" {
			fmt.Fprint(out, " ", op)
		}
		fmt.Fprintln(out)
		n.ForEachChild(func(child *ast.Node) bool {
			visit(child, depth+1)
			return false
		})
	}
	visit(file.AsNode(), 0)
	for _, d := range file.Diagnostics() {
		fmt.Fprintf(out, "error %d %d %d\n", d.Code(), d.Pos(), d.End())
	}
}
