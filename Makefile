BLOOD ?= $(if $(wildcard .cache/blood),.cache/blood,blood)
export PATH := $(if $(wildcard .cache/go-sdk/go/bin),$(CURDIR)/.cache/go-sdk/go/bin:)$(PATH)

.PHONY: test build scanner parser binder checker conformance oracle

test:
	$(BLOOD) check
	$(BLOOD) lint
	$(BLOOD) test

build:
	$(BLOOD) build

conformance: build
	node tests/conformance.mjs

.PHONY: oracle-bin project
oracle-bin:
	@if [ ! -f .cache/oracle/node_modules/typescript/package.json ] || ! grep -q '"version": "7.1.2"' .cache/oracle/node_modules/typescript/package.json; then \
		npm install --prefix .cache/oracle --ignore-scripts --no-audit --no-fund --no-save typescript@7.1.2; \
	fi

oracle: oracle-bin
	node tests/conformance.mjs --oracle

project: build oracle-bin libraries
	node tests/project.mjs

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

.PHONY: semantics
semantics: libraries
	BLOOD="$(BLOOD)" node tests/semantics.mjs

.PHONY: bench-build
bench-build: oracle-bin libraries
	BLOOD="$(BLOOD)" node bench/build.mjs

.PHONY: package
package:
	BLOOD="$(BLOOD)" node tools/package.mjs

.PHONY: bench-declarations
bench-declarations: oracle-bin libraries
	BLOOD="$(BLOOD)" BUILD_PHASE=declarations node bench/build.mjs

.PHONY: bench-repeat
bench-repeat: oracle-bin libraries
	BLOOD="$(BLOOD)" BUILD_PHASE=unchanged node bench/build.mjs
	BLOOD="$(BLOOD)" BUILD_PHASE=edit node bench/build.mjs

.PHONY: verify-blood verify-bench verify corpus
corpus:
	BLOOD="$(BLOOD)" node tests/corpus.mjs

verify-blood:
	BLOOD="$(BLOOD)" node tools/verify.mjs

verify-bench: oracle-bin libraries
	BLOOD="$(BLOOD)" node bench/run.mjs --smoke
	BLOOD="$(BLOOD)" BUILD_PHASE=declarations node bench/build.mjs --smoke

verify: test verify-blood corpus scanner parser binder checker semantics project program conformance oracle package verify-bench
