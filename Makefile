BLOOD ?= $(if $(wildcard .cache/blood),.cache/blood,blood)

.PHONY: test build scanner parser binder checker conformance oracle

test:
	$(BLOOD) check
	$(BLOOD) lint
	$(BLOOD) test

build:
	$(BLOOD) build

conformance: build
	node tests/conformance.mjs

oracle:
	npm install --prefix .cache/oracle --ignore-scripts --no-audit --no-fund --no-save typescript@7.1.2
	node tests/conformance.mjs --oracle

scanner: build
	node tests/scanner.mjs

parser: build
	node tests/parser.mjs

binder: build
	node tests/binder.mjs

checker: build
	node tests/checker.mjs

.PHONY: bench
bench:
	BLOOD="$(BLOOD)" node bench/run.mjs

.PHONY: program
program: build
	node tests/program.mjs

.PHONY: libraries
libraries: build
	node tests/libraries.mjs
