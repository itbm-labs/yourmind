package main

import (
	"log"
	"runtime"

	"github.com/itbm-labs/yourmind/frontend"
	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/obsidian"
	"github.com/itbm-labs/yourmind/internal/update"
	"github.com/itbm-labs/yourmind/internal/vault"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// buildDarwinMenu constructs a macOS application menu that keeps standard app,
// window, and clipboard editing shortcuts (Cut/Copy/Paste/Select All) whilst
// adding "Check for Updates…" and "Acknowledgements", and omitting Wails's default ViewMenu (which
// intercepts Cmd+0/+/-/R from the mind map canvas), Edit Undo/Redo/Delete roles
// (which conflict with canvas undo and Backspace node deletion), and HelpMenu
// (which links out to wails.io).
func buildDarwinMenu(openAcknowledgements func() error) *application.Menu {
	menu := application.NewMenu()
	appMenu := menu.AddSubmenu("YourMind")
	if application.Get() != nil {
		appMenu.AddRole(application.About)
	}
	appMenu.Add("Check for Updates…").OnClick(func(*application.Context) {
		if wailsApp := application.Get(); wailsApp != nil {
			wailsApp.Event.Emit(update.EventOpenUpdates)
		}
	})
	appMenu.Add(acknowledgementsLabel).OnClick(func(*application.Context) {
		if err := openAcknowledgements(); err != nil {
			log.Printf("open acknowledgements: %v", err)
		}
	})
	if application.Get() != nil {
		appMenu.AddSeparator()
		appMenu.AddRole(application.ServicesMenu)
		appMenu.AddSeparator()
		appMenu.AddRole(application.Hide)
		appMenu.AddRole(application.HideOthers)
		appMenu.AddRole(application.UnHide)
		appMenu.AddSeparator()
		appMenu.AddRole(application.Quit)
	}
	menu.AddRole(application.FileMenu)

	editMenu := menu.AddSubmenu("Edit")
	editMenu.AddRole(application.Cut)
	editMenu.AddRole(application.Copy)
	editMenu.AddRole(application.Paste)
	editMenu.AddRole(application.PasteAndMatchStyle)
	editMenu.AddRole(application.SelectAll)

	menu.AddRole(application.WindowMenu)
	return menu
}

func main() {
	cfgDir, err := config.DefaultConfigDir()
	if err != nil {
		log.Fatalf("resolve config directory: %v", err)
	}
	store, err := config.NewStore(cfgDir)
	if err != nil {
		log.Fatalf("load config store: %v", err)
	}

	svc := vault.NewService(store)
	obsSvc := obsidian.NewService(store, svc)
	updateMgr := update.NewManager(store, update.Options{})
	appService := NewApp(svc)
	appService.SetUpdater(updateMgr)
	appService.SetObsidian(obsSvc)

	distFS, err := frontend.DistFS()
	if err != nil {
		log.Fatalf("load embedded frontend: %v", err)
	}

	app := application.New(application.Options{
		Name:        "YourMind",
		Description: "Local-first desktop mind mapping with Obsidian-style vaults",
		Services: []application.Service{
			application.NewService(appService),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(distFS),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	if err := updateMgr.Attach(app); err != nil {
		log.Printf("initialise self-updater: %v", err)
	}

	if runtime.GOOS == "darwin" {
		app.Menu.Set(buildDarwinMenu(appService.OpenAcknowledgements))
	}

	mainWindow := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "YourMind",
		Width:            1360,
		Height:           860,
		MinWidth:         840,
		MinHeight:        560,
		BackgroundColour: application.NewRGB(248, 250, 252),
		URL:              "/",
	})
	// YourMind quits with its last window, so the Acknowledgements window must not outlive this one.
	mainWindow.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
		closeAcknowledgements()
	})

	if err := app.Run(); err != nil {
		log.Fatalf("wails run: %v", err)
	}
}
