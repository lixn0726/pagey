// GOffice — minimal office viewer/editor: embedded web frontend served over a
// loopback HTTP API, displayed in a native webview window. Multi-window =
// multi-process: extra windows are spawned via /api/spawn (see server).
//
// Usage:
//
//	goffice [file.xlsx|file.docx|file.csv]   open app window (optional file)
//	goffice --new                            open app window with a blank xlsx
//	goffice --import file.xlsx               open file as a temp import (save-as)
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

	"goffice/internal/office"
	"goffice/internal/server"
	"goffice/web"

	webview "github.com/webview/webview_go"
)

func main() {
	serve := flag.String("serve", "", "dev mode: serve HTTP at ADDR only (e.g. :8080), no window")
	newDoc := flag.Bool("new", false, "start with a blank xlsx doc")
	importDoc := flag.Bool("import", false, "open PATH as a temp import (Doc.Path \"\", save-as required)")
	flag.Parse()

	initialDoc := buildInitialDoc(*newDoc, *importDoc, flag.Arg(0))

	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		log.Fatalf("embed dist: %v", err)
	}

	if *serve != "" {
		serveOnly(dist, *serve, initialDoc)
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
		if err := http.Serve(ln, server.New(dist, false, initialDoc, hooks)); err != nil {
			log.Fatalf("http: %v", err)
		}
	}()

	w.SetTitle("GOffice")
	w.SetSize(1280, 840, webview.HintNone)
	w.Navigate(url)
	w.Run()
}

// serveOnly runs the HTTP API + static frontend without a window (headless).
func serveOnly(dist fs.FS, addr string, initial *office.Doc) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatalf("listen %s: %v", addr, err)
	}
	fmt.Printf("serving http://%s\n", displayAddr(ln.Addr().String()))
	log.Fatal(http.Serve(ln, server.New(dist, true, initial, server.Hooks{})))
}

// buildInitialDoc constructs the doc this instance starts with, per the
// launch flags: --new → blank xlsx; --import PATH → loaded with Path ""
// (temp import, save-as required); plain PATH → loaded; none → nil.
// Load failures are logged and degrade to nil (welcome screen).
func buildInitialDoc(newDoc, importDoc bool, path string) *office.Doc {
	if newDoc {
		return office.BlankXLSX()
	}
	if path == "" {
		return nil
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		log.Printf("goffice: resolve %q: %v", path, err)
		return nil
	}
	doc, err := office.Load(abs)
	if err != nil {
		log.Printf("goffice: initial open %q failed: %v", abs, err)
		return nil
	}
	if importDoc {
		doc.Path = ""
	}
	log.Printf("goffice: opened %s", abs)
	return doc
}

// displayAddr prettifies ":8080"-style addresses for the log line.
func displayAddr(addr string) string {
	if addr != "" && addr[0] == ':' {
		return "127.0.0.1" + addr
	}
	return addr
}
