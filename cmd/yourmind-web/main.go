package main

import (
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"time"

	"github.com/itbm-labs/yourmind/frontend"
	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/server"
	"github.com/itbm-labs/yourmind/internal/vault"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:4173", "local listen address")
	vaultPath := flag.String("vault", "", "optional local folder path to register and open immediately as a vault")
	vaultName := flag.String("vault-name", "", "optional display name for the -vault folder")
	seedSample := flag.Bool("seed", true, "seed starter mind maps if the -vault folder is empty")
	apiOnly := flag.Bool("api-only", false, "serve only the /api endpoints (use with Vite dev server)")
	openBrowser := flag.Bool("open", false, "open YourMind in the default browser on startup")
	flag.Parse()

	cfgDir, err := config.DefaultConfigDir()
	if err != nil {
		log.Fatalf("resolve config directory: %v", err)
	}
	store, err := config.NewStore(cfgDir)
	if err != nil {
		log.Fatalf("load config store: %v", err)
	}

	svc := vault.NewService(store, "web")

	if *vaultPath != "" {
		v, err := svc.AddVault(*vaultPath, *vaultName, true, *seedSample)
		if err != nil {
			log.Fatalf("open vault %q: %v", *vaultPath, err)
		}
		log.Printf("Vault ready: %s (%s)", v.Name, v.Path)
	}

	var staticFS fs.FS
	if !*apiOnly {
		dist, err := frontend.DistFS()
		if err != nil {
			log.Fatalf("load embedded frontend: %v", err)
		}
		staticFS = dist
	}

	handler := server.NewHandler(svc, staticFS)
	url := fmt.Sprintf("http://%s", *addr)
	log.Printf("YourMind local server running at %s (100%% local, zero AI, zero cloud sync)", url)

	if *openBrowser {
		go func() {
			time.Sleep(300 * time.Millisecond)
			_ = launchBrowser(url)
		}()
	}

	srv := &http.Server{
		Addr:              *addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}
	if err := srv.ListenAndServe(); err != nil {
		fmt.Fprintf(os.Stderr, "server error: %v\n", err)
		os.Exit(1)
	}
}

func launchBrowser(url string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", url).Start()
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	default:
		return exec.Command("xdg-open", url).Start()
	}
}
