.PHONY: help build-frontend bindings dev-desktop build-desktop package-dmg test acknowledgements clean

help:
	@echo "YourMind — local-first desktop mind mapping with Obsidian-style vaults"
	@echo ""
	@echo "  make build-frontend Install frontend dependencies and build frontend/dist"
	@echo "  make bindings       Generate Wails v3 TypeScript bindings in frontend/bindings"
	@echo "  make dev-desktop    Launch Wails v3 native desktop app in dev mode"
	@echo "  make build-desktop  Build native desktop app with Wails v3"
	@echo "  make package-dmg    Build universal macOS .app and package into a .dmg (macOS only)"
	@echo "  make test           Run Go and frontend tests, lint, and TypeScript typecheck"
	@echo "  make acknowledgements Write frontend/acknowledgements.html again after a dependency changes"
	@echo "  make clean          Remove build outputs (bin, build/bin, frontend/dist)"

build-frontend:
	cd frontend && npm ci && npm run build

bindings:
	wails3 generate bindings -f '-tags purego' -ts -i -clean=true

dev-desktop:
	wails3 dev

build-desktop:
	wails3 build

package-dmg:
	wails3 task darwin:package:universal
	./scripts/package-dmg.sh

# The Go tests read the npm packages' licences, so install the packages first.
frontend/node_modules: frontend/package-lock.json
	cd frontend && npm ci
	@touch $@

test: frontend/node_modules
	go test -v -race -tags purego ./...
	go vet -tags purego ./...
	cd frontend && npm run lint && npx tsc -b && npm test

# The Acknowledgements window's page, from the licences of everything that the
# app includes. go test ./build/acknowledgements fails until this runs again
# after a dependency changes.
acknowledgements:
	cd frontend && npm ci
	go run ./build/acknowledgements -o frontend/acknowledgements.html

clean:
	rm -rf bin build/bin frontend/dist
