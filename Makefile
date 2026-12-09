.PHONY: help build-frontend build-web run-web dev-desktop build-desktop test clean

help:
	@echo "YourMind — local-first mind mapping with Obsidian-style vaults"
	@echo ""
	@echo "  make build-web      Build frontend and pure-Go single binary (bin/yourmind-web)"
	@echo "  make run-web        Build and start local Go web server on http://127.0.0.1:4173"
	@echo "  make dev-desktop    Launch Wails v2 native desktop app in dev mode"
	@echo "  make build-desktop  Build native desktop app with Wails v2"
	@echo "  make test           Run Go backend unit tests and TypeScript typecheck"

build-frontend:
	cd frontend && npm install && npm run build

build-web: build-frontend
	mkdir -p bin
	go build -o bin/yourmind-web ./cmd/yourmind-web

run-web: build-web
	./bin/yourmind-web

dev-desktop:
	wails dev

build-desktop: build-frontend
	wails build

test:
	go test -v ./internal/...
	cd frontend && npx tsc --noEmit

clean:
	rm -rf bin build frontend/dist
