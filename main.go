// GOffice — minimal office viewer/editor: embedded web frontend served over a
// loopback HTTP API, displayed in a native webview window.
//
// Usage:
//
//	goffice [file.xlsx|file.docx|file.csv]   open app window (optional file)
//	goffice --serve :8080 [file]             dev mode: HTTP server only, no window
package main

import (
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"path/filepath"

	"goffice/internal/server"
	"goffice/web"

	webview "github.com/webview/webview_go"
)

func main() {
	serve := flag.String("serve", "", "dev mode: serve HTTP at ADDR only (e.g. :8080), no window")
	flag.Parse()

	// First non-flag argument is a file to open on launch.
	initialPath := flag.Arg(0)
	if initialPath != "" {
		if abs, err := filepath.Abs(initialPath); err == nil {
			initialPath = abs
		}
	}

	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		log.Fatalf("embed dist: %v", err)
	}

	if *serve != "" {
		serveOnly(dist, *serve, initialPath)
		return
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatalf("listen: %v", err)
	}
	url := fmt.Sprintf("http://%s", ln.Addr().String())

	w := webview.New(false)
	defer w.Destroy()

	hooks := server.Hooks{
		Dispatch: w.Dispatch,
		OpenDialog: func() (string, error) {
			res := make(chan string, 1)
			w.Dispatch(func() { res <- nativeOpenDialog() })
			return <-res, nil
		},
		SaveDialog: func(name string) (string, error) {
			res := make(chan string, 1)
			w.Dispatch(func() { res <- nativeSaveDialog(name) })
			return <-res, nil
		},
		Quit: func() { w.Terminate() },
	}

	go func() {
		if err := http.Serve(ln, server.New(dist, false, initialPath, hooks)); err != nil {
			log.Fatalf("http: %v", err)
		}
	}()

	w.SetTitle("GOffice")
	w.SetSize(1280, 840, webview.HintNone)
	w.Navigate(url)
	w.Run()
}

// serveOnly runs the HTTP API + static frontend without a window (headless).
func serveOnly(dist fs.FS, addr, initialPath string) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatalf("listen %s: %v", addr, err)
	}
	fmt.Printf("serving http://%s\n", displayAddr(ln.Addr().String()))
	log.Fatal(http.Serve(ln, server.New(dist, true, initialPath, server.Hooks{})))
}

// displayAddr prettifies ":8080"-style addresses for the log line.
func displayAddr(addr string) string {
	if addr != "" && addr[0] == ':' {
		return "127.0.0.1" + addr
	}
	return addr
}
