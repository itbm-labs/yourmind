package main

import (
	"log"

	"github.com/itbm-labs/yourmind/frontend"
	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/vault"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
)

func main() {
	cfgDir, err := config.DefaultConfigDir()
	if err != nil {
		log.Fatalf("resolve config directory: %v", err)
	}
	store, err := config.NewStore(cfgDir)
	if err != nil {
		log.Fatalf("load config store: %v", err)
	}

	svc := vault.NewService(store, "desktop")
	app := NewApp(svc)

	distFS, err := frontend.DistFS()
	if err != nil {
		log.Fatalf("load embedded frontend: %v", err)
	}

	err = wails.Run(&options.App{
		Title:     "YourMind",
		Width:     1360,
		Height:    860,
		MinWidth:  840,
		MinHeight: 560,
		AssetServer: &assetserver.Options{
			Assets: distFS,
		},
		BackgroundColour: &options.RGBA{R: 248, G: 250, B: 252, A: 1},
		OnStartup:        app.startup,
		Bind: []any{
			app,
		},
	})
	if err != nil {
		log.Fatalf("wails run: %v", err)
	}
}
