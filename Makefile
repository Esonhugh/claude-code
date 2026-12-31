
VERSION := 2.1.302
BUILD_OS := $(shell uname -s | tr '[:upper:]' '[:lower:]')
BUILD_ARCH := $(shell uname -m | sed -e 's/^aarch64$$/arm64/' -e 's/^x86_64$$/x64/')
FILE := ./dist/release/claude-code-v$(VERSION)-$(BUILD_OS)-$(BUILD_ARCH)
CLAUDE_NPM_PACKAGE := @anthropic-ai/claude-code
CLAUDE_VERSION ?= latest
CLAUDE_PACK_DIR ?= package/npm
CLAUDE_PACK_EXTRACT_DIR ?= $(CLAUDE_PACK_DIR)/extracted
CLAUDE_PLATFORM_PACKAGE ?= auto
CLAUDE_BINARY_OUT ?= official-claude
CLAUDE_KEEP_PACK ?= 0

.PHONY: build linux-baseline test release-check check-mods-control-types download-claude clean-download-claude \
	desktop desktop-package desktop-install desktop-stage desktop-start desktop-test desktop-e2e clean-desktop

build:
	-bun ./scripts/build-search-tools.mjs
ifneq ($(strip $(CLAUDE_CODE_BUILD_DIR)),)
	CLAUDE_CODE_VERSION=$(VERSION) CLAUDE_CODE_BUILD_DIR="$(CLAUDE_CODE_BUILD_DIR)" bun package:binary
else
	CLAUDE_CODE_VERSION=$(VERSION) bun package:binary
	mv $(FILE) ./built-claude
endif

# Desktop app (desktop/): `make desktop` builds the binary and the installers
# for this platform into desktop/release/; DESKTOP_SIDECAR picks another binary.
DESKTOP_SIDECAR ?= ./built-claude

# In two steps so that -j cannot stage the binary before it is built.
desktop:
	$(MAKE) build
	$(MAKE) desktop-package

desktop-package: desktop-stage desktop-install
	cd desktop && CSC_IDENTITY_AUTO_DISCOVERY=false bunx electron-builder --publish never -c.extraMetadata.version="$(VERSION)"

desktop-install:
	cd desktop && bun install --frozen-lockfile

desktop-stage:
	@test -x "$(DESKTOP_SIDECAR)" || { echo "No binary at $(DESKTOP_SIDECAR); run make build first" >&2; exit 1; }
	cd desktop && bun ./stage-sidecar.mjs "$(abspath $(DESKTOP_SIDECAR))"

desktop-start:
	$(MAKE) build
	$(MAKE) desktop-stage desktop-install
	cd desktop && bun run start

desktop-test: desktop-install
	cd desktop && bun test

# The app runs as a signed-out user, as in CI; xvfb-run on Linux without a display.
desktop-e2e: desktop-stage desktop-install
	cd desktop && if [ "$(BUILD_OS)" = linux ] && [ -z "$$DISPLAY" ]; then CI= xvfb-run -a bun run e2e; else CI= bun run e2e; fi

clean-desktop:
	rm -rf desktop/sidecar desktop/release

linux-baseline:
	CLAUDE_CODE_VERSION=$(VERSION) CLAUDE_CODE_BINARY_TARGET=bun-linux-x64-baseline bun package:binary

test:
	./built-claude --dangerously-skip-permissions

release-check:
	node -e "const p=require('./package.json'); if (p.version !== '0.0.0-dev') { console.error('package.json version must stay 0.0.0-dev, got ' + p.version); process.exit(1); }"
	bun run check:changelog $(VERSION)
	bun ./video/scripts/sync-version.mjs --check $(VERSION)
	bun run test:changelog
	bun ./scripts/check-readme-test-paths.mjs
	bun run build:web
	bunx tsc --noEmit --pretty false
	$(MAKE) check-mods-control-types
	bun run lint
	bun run audit:missing
	mkdir -p dist; dir=$$(mktemp -d dist/release-check.XXXXXX) || exit 1; \
	CLAUDE_CODE_VERSION=$(VERSION) CLAUDE_CODE_BUILD_DIR="$$dir/build" bun run build && \
	node "$$dir/build/dist/cli.js" --version | grep -F "$(VERSION) (Claude Code)" && \
	node "$$dir/build/dist/cli.js" --help >/dev/null; \
	status=$$?; rm -rf "$$dir"; exit $$status
	bun ./scripts/check-web-size.mjs
	git diff --check

check-mods-control-types:
	bun ./scripts/check-mods-control-types.mjs

download-claude:
	mkdir -p $(CLAUDE_PACK_DIR)
	rm -rf $(CLAUDE_PACK_EXTRACT_DIR)
	version=$$(bunx npm view "$(CLAUDE_NPM_PACKAGE)@$(CLAUDE_VERSION)" version); \
	os=$$(uname -s | tr '[:upper:]' '[:lower:]'); \
	arch=$$(uname -m); \
	case "$$arch" in \
		arm64|aarch64) arch=arm64 ;; \
		x86_64|amd64) arch=x64 ;; \
		*) echo "Unsupported architecture: $$arch" >&2; exit 1 ;; \
	esac; \
	case "$$os" in \
		darwin) platform="darwin-$$arch" ;; \
		linux) platform="linux-$$arch" ;; \
		msys*|mingw*|cygwin*) platform="win32-$$arch" ;; \
		*) echo "Unsupported OS: $$os" >&2; exit 1 ;; \
	esac; \
	if [ "$(CLAUDE_PLATFORM_PACKAGE)" = "auto" ]; then \
		platform_pkg="$(CLAUDE_NPM_PACKAGE)-$$platform"; \
	else \
		platform_pkg="$(CLAUDE_PLATFORM_PACKAGE)"; \
	fi; \
	tgz=$$(cd $(CLAUDE_PACK_DIR) && bunx npm pack "$$platform_pkg@$$version" | tail -n 1); \
	echo "$$platform_pkg@$$version" > $(CLAUDE_PACK_DIR)/latest-package.txt; \
	echo "$$tgz" > $(CLAUDE_PACK_DIR)/latest-tarball.txt; \
	mkdir -p $(CLAUDE_PACK_EXTRACT_DIR); \
	tar -xzf "$(CLAUDE_PACK_DIR)/$$tgz" -C $(CLAUDE_PACK_EXTRACT_DIR) --strip-components=1; \
	bin=$$(find "$(CLAUDE_PACK_EXTRACT_DIR)" -type f \( -name claude -o -name claude.exe \) | head -n 1); \
	if [ -z "$$bin" ]; then \
		echo "Could not find claude or claude.exe in $(CLAUDE_PACK_DIR)/$$tgz" >&2; \
		find "$(CLAUDE_PACK_EXTRACT_DIR)" -maxdepth 3 -type f >&2; \
		exit 1; \
	fi; \
	out="$(CLAUDE_BINARY_OUT)"; \
	case "$$bin" in *.exe) out="$(CLAUDE_BINARY_OUT).exe" ;; esac; \
	cp "$$bin" "$$out"; \
	chmod +x "$$out"; \
	printf "Downloaded %s -> %s/%s\n" "$$platform_pkg@$$version" "$(CLAUDE_PACK_DIR)" "$$tgz"; \
	printf "Extracted -> %s\n" "$(CLAUDE_PACK_EXTRACT_DIR)"; \
	printf "Binary -> %s\n" "$$out"; \
	if [ "$(CLAUDE_KEEP_PACK)" != "1" ]; then \
		rm -rf "$(CLAUDE_PACK_DIR)"; \
		printf "Cleaned -> %s\n" "$(CLAUDE_PACK_DIR)"; \
	fi

clean-download-claude:
	rm -rf $(CLAUDE_PACK_DIR)

clean: 
	rm -rf .*.bun-build
