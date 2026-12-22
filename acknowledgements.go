package main

import (
	"net/url"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	// eventColorMode tells every window that the user chose another colour mode.
	eventColorMode = "yourmind:color-mode"

	// acknowledgementsLabel names the menu item and its window. build/darwin/Credits.rtf, which the
	// macOS About panel shows, refers to the menu item by this name.
	acknowledgementsLabel      = "Acknowledgements"
	acknowledgementsWindowName = "acknowledgements"

	// acknowledgementsPage is built from frontend/acknowledgements.html, which `make acknowledgements`
	// writes from the licences of everything that YourMind includes.
	acknowledgementsPage = "/acknowledgements.html"
)

// OpenAcknowledgements opens the window that lists the open source software in YourMind with its
// licences, or brings that window forward if it is already open.
func (a *App) OpenAcknowledgements() error {
	wailsApp := application.Get()
	if wailsApp == nil {
		return errRuntimeNotReady
	}
	// The menu and the command palette can both call this at once, so only one call may look for the
	// window and create it at a time.
	a.acknowledgementsMu.Lock()
	defer a.acknowledgementsMu.Unlock()

	if win, ok := wailsApp.Window.GetByName(acknowledgementsWindowName); ok {
		if win.IsMinimised() {
			win.UnMinimise()
		}
		win.Show()
		win.Focus()
		return nil
	}
	mode := a.svc.GetState().ColorMode
	dark := mode == "dark" || (mode == "system" && wailsApp.Env.IsDarkMode())
	wailsApp.Window.NewWithOptions(acknowledgementsWindowOptions(mode, dark))
	return nil
}

// closeAcknowledgements closes the Acknowledgements window if it is open.
func closeAcknowledgements() {
	wailsApp := application.Get()
	if wailsApp == nil {
		return
	}
	if win, ok := wailsApp.Window.GetByName(acknowledgementsWindowName); ok {
		win.Close()
	}
}

func acknowledgementsWindowOptions(mode string, dark bool) application.WebviewWindowOptions {
	// These match --canvas-bg in frontend/src/index.css, so that the window does not flash as it loads.
	background := application.NewRGB(0xf6, 0xf8, 0xfb)
	if dark {
		background = application.NewRGB(0x10, 0x12, 0x17)
	}
	return application.WebviewWindowOptions{
		Name:             acknowledgementsWindowName,
		Title:            acknowledgementsLabel,
		Width:            680,
		Height:           760,
		MinWidth:         420,
		MinHeight:        320,
		BackgroundColour: background,
		URL:              acknowledgementsPage + "?" + url.Values{"mode": {mode}}.Encode(),
	}
}
