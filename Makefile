BLOOD ?= $(if $(wildcard .cache/blood),.cache/blood,blood)
BANDAGE ?= $(if $(wildcard .cache/bandage),.cache/bandage,$(if $(shell command -v bandage 2>/dev/null),bandage,.cache/bandage))
export PATH := $(if $(wildcard .cache/go-sdk/go/bin),$(CURDIR)/.cache/go-sdk/go/bin:)$(PATH)

.PHONY: test build build-pgo bandage bandage-bin hooks scanner conformance oracle diagnostics

test:
	$(BLOOD) check
	$(BLOOD) lint
	$(BLOOD) test

build:
	@if [ -n "$(TSB_PREBUILT)" ]; then test -x ./tsb || { echo "TSB_PREBUILT=1 but ./tsb is missing" >&2; exit 1; }; else $(BLOOD) build; fi

build-pgo:
	BLOOD="$(BLOOD)" node tools/pgo.mjs --out tsb

bandage-bin:
	@if [ ! -x .cache/bandage ]; then \
		mkdir -p .cache; \
		if [ ! -d .cache/bandage-src ]; then \
			git clone --depth 1 https://github.com/anveld-dev/bandage.git .cache/bandage-src; \
		fi; \
		BANDAGE_BLOOD_VER=$$(sed -n 's/.*toolchain:[[:space:]]*"\([^"]*\)".*/\1/p' .cache/bandage-src/package.blood); \
		if [ ! -x .cache/blood-$$BANDAGE_BLOOD_VER/bin/blood ]; then \
			curl -fsSL "https://raw.githubusercontent.com/anomalyco/blood/v$$BANDAGE_BLOOD_VER/tools/install/install.sh" \
				| sh -s -- --version "$$BANDAGE_BLOOD_VER" --root "$(CURDIR)/.cache/blood-$$BANDAGE_BLOOD_VER"; \
		fi; \
		(cd .cache/bandage-src && "$(CURDIR)/.cache/blood-$$BANDAGE_BLOOD_VER/bin/blood" pkg fetch && "$(CURDIR)/.cache/blood-$$BANDAGE_BLOOD_VER/bin/blood" build --release); \
		cp .cache/bandage-src/bandage .cache/bandage; \
		chmod +x .cache/bandage; \
	fi

bandage: bandage-bin
	$(BANDAGE) --top 0 --fail-on warn

hooks: bandage-bin
	chmod +x .githooks/pre-commit
	git config core.hooksPath .githooks

conformance: build
	node tests/conformance.mjs

.PHONY: oracle-bin tsrs-bin project cache pkg-index
oracle-bin:
	@if [ ! -f .cache/oracle/node_modules/typescript/package.json ] || ! grep -q '"version": "7.1.2"' .cache/oracle/node_modules/typescript/package.json; then \
		npm install --prefix .cache/oracle --ignore-scripts --no-audit --no-fund --no-save typescript@7.1.2; \
	fi

tsrs-bin:
	@if [ ! -f .cache/tsrs/node_modules/tsrs/package.json ] || ! grep -q '"version": "7.1.0"' .cache/tsrs/node_modules/tsrs/package.json; then \
		npm install --prefix .cache/tsrs --ignore-scripts --no-audit --no-fund --no-save tsrs@7.1.0; \
	fi

oracle: oracle-bin
	node tests/conformance.mjs --oracle

project: build oracle-bin libs
	node tests/project.mjs

cache: build libs
	node tests/cache.mjs

pkg-index: build libs
	node tests/pkg_index.mjs

scanner: build
	node tests/scanner.mjs

diagnostics: build oracle-bin libs
	node tests/diagnostics.mjs

.PHONY: bench
bench:
	BLOOD="$(BLOOD)" node bench/run.mjs

.PHONY: program
program: build
	node tests/program.mjs

.PHONY: libs libraries
libs: build
	node tests/libraries.mjs --prepare

libraries: build
	node tests/libraries.mjs

.PHONY: bench-check bench-build bench-declarations bench-solution bench-repeat bench-all
bench-check: oracle-bin tsrs-bin libs
	BLOOD="$(BLOOD)" BUILD_PHASE=check node bench/build.mjs

bench-build: oracle-bin tsrs-bin libs
	BLOOD="$(BLOOD)" node bench/build.mjs

.PHONY: package
package:
	BLOOD="$(BLOOD)" node tools/package.mjs

bench-declarations: oracle-bin tsrs-bin libs
	BLOOD="$(BLOOD)" BUILD_PHASE=declarations node bench/build.mjs

bench-solution: oracle-bin tsrs-bin libs
	BLOOD="$(BLOOD)" BUILD_PHASE=solution node bench/build.mjs

bench-repeat: oracle-bin tsrs-bin libs
	BLOOD="$(BLOOD)" BUILD_PHASE=unchanged node bench/build.mjs
	BLOOD="$(BLOOD)" BUILD_PHASE=edit node bench/build.mjs

bench-all: bench-check bench-build bench-declarations bench-solution bench-repeat

.PHONY: verify-blood verify-bench verify corpus corpus-semantics emit declarations sourcemaps ecosystem realworld realworld-ci fuzz
corpus:
	BLOOD="$(BLOOD)" node tests/corpus.mjs

corpus-semantics: libs
	BLOOD="$(BLOOD)" node tests/corpus-semantics.mjs

emit: build oracle-bin libs
	node tests/emit.mjs

declarations: build oracle-bin libs
	node tests/declarations.mjs

sourcemaps: build oracle-bin libs
	node tests/sourcemaps.mjs

ecosystem: build oracle-bin libs
	node tests/ecosystem.mjs

realworld: build oracle-bin libs
	node tools/realworld.mjs --bin ./tsb --install --fault --markdown

realworld-ci: build oracle-bin libs
	node tools/realworld.mjs --bin ./tsb --install --ci --fault --markdown

fuzz: build libs
	node tests/fuzz.mjs

verify-blood:
	BLOOD="$(BLOOD)" node tools/verify.mjs

verify-bench: build oracle-bin tsrs-bin libs
	BLOOD="$(BLOOD)" TSB_BIN="$(CURDIR)/tsb" node bench/run.mjs --smoke
	BLOOD="$(BLOOD)" TSB_BIN="$(CURDIR)/tsb" BUILD_PHASE=declarations node bench/build.mjs --smoke
	BLOOD="$(BLOOD)" TSB_BIN="$(CURDIR)/tsb" BUILD_PHASE=check node bench/build.mjs --smoke

.PHONY: changes-validate changes-preview
changes-validate:
	node scripts/changes-validate.mjs

changes-preview:
	node scripts/changes-preview.mjs

verify: test bandage verify-blood libraries corpus corpus-semantics scanner diagnostics project cache pkg-index program conformance emit declarations sourcemaps ecosystem fuzz package verify-bench
