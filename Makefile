.PHONY: help build-frontend dev-desktop build-desktop test clean

help:
	@echo "YourMind — local-first desktop mind mapping with Obsidian-style vaults"
	@echo ""
	@echo "  make build-frontend Install frontend dependencies and build frontend/dist"
	@echo "  make dev-desktop    Launch Wails v2 native desktop app in dev mode"
	@echo "  make build-desktop  Build native desktop app with Wails v2"
	@echo "  make test           Run Go backend unit tests, frontend lint, and TypeScript typecheck"
	@echo "  make clean          Remove build outputs (build/, frontend/dist)"

build-frontend:
	cd frontend && npm install && npm run build

dev-desktop:
	wails dev

build-desktop: build-frontend
	wails build

test:
	go test -v -race ./...
	cd frontend && npm run lint && npx tsc -b

clean:
	rm -rf build frontend/dist
