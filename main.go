// Pagey (formerly GOffice) — minimal office viewer/editor: embedded web frontend
// served over a loopback HTTP API, displayed in a native webview window. Multi-window
// = multi-process: extra windows are spawned via /api/spawn (see server).
//
// Usage:
//
//	goffice [file.xlsx|file.docx|file.csv|file.md|file.markdown]   open app window (optional file)
//	goffice --new                                                  open app window with a blank xlsx
//	goffice --new-docx                                             open app window with a blank docx
//	goffice --new-md                                               open app window with a blank markdown
//	goffice --import file.xlsx                                     open file as a temp import (save-as)
//	goffice --serve :8080 [file]                                   dev mode: HTTP server only, no window
package main

import (
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"goffice/internal/office"
	"goffice/internal/server"
	"goffice/web"

	webview "github.com/webview/webview_go"
)

type openFileQueue struct {
	mu    sync.Mutex
	paths []string
	urls  []server.PendingWebOpen
	w     webview.WebView
}

func (q *openFileQueue) notifyDrainLocked(w webview.WebView) {
	if w != nil {
		w.Dispatch(func() {
			w.Eval("window.__gofficeDrainOpens && window.__gofficeDrainOpens()")
		})
	}
}

func (q *openFileQueue) enqueue(path string) {
	if path == "" {
		return
	}
	if abs, err := filepath.Abs(path); err == nil {
		path = abs
	}
	q.mu.Lock()
	q.paths = append(q.paths, path)
	w := q.w
	q.mu.Unlock()
	q.notifyDrainLocked(w)
}

func (q *openFileQueue) enqueueURL(item server.PendingWebOpen) {
	if item.URL == "" {
		return
	}
	q.mu.Lock()
	q.urls = append(q.urls, item)
	w := q.w
	q.mu.Unlock()
	q.notifyDrainLocked(w)
}

func (q *openFileQueue) drain() []string {
	q.mu.Lock()
	out := q.paths
	q.paths = nil
	q.mu.Unlock()
	return out
}

func (q *openFileQueue) drainURLs() []server.PendingWebOpen {
	q.mu.Lock()
	out := q.urls
	q.urls = nil
	q.mu.Unlock()
	return out
}

func (q *openFileQueue) setWebView(w webview.WebView) {
	q.mu.Lock()
	q.w = w
	hasPending := w != nil && (len(q.paths) > 0 || len(q.urls) > 0)
	q.mu.Unlock()
	if hasPending {
		q.notifyDrainLocked(w)
	}
}

var openQueue openFileQueue

// cleanMacOSArgs removes macOS LaunchServices process serial number flags
// (e.g. -psn_0_12345) from args[1:] so flag.Parse does not reject them.
func cleanMacOSArgs(args []string) []string {
	if len(args) == 0 {
		return args
	}
	out := make([]string, 0, len(args))
	out = append(out, args[0])
	for _, a := range args[1:] {
		if strings.HasPrefix(a, "-psn_") {
			continue
		}
		out = append(out, a)
	}
	return out
}

func main() {
	os.Args = cleanMacOSArgs(os.Args)

	serve := flag.String("serve", "", "dev mode: serve HTTP at ADDR only (e.g. :8080), no window")
	newDoc := flag.Bool("new", false, "start with a blank xlsx doc")
	newDocx := flag.Bool("new-docx", false, "start with a blank docx doc")
	newMD := flag.Bool("new-md", false, "start with a blank markdown doc")
	importDoc := flag.Bool("import", false, "open PATH as a temp import (Doc.Path \"\", save-as required)")
	flag.Parse()

	initialWeb, hasInitialWeb := resolveInitialWebURL(*newDoc, *newDocx, *newMD, *importDoc, flag.Arg(0))
	var initialDir string
	var initialDoc *office.Doc
	if !hasInitialWeb {
		initialDir = resolveInitialDir(*newDoc, *newDocx, *newMD, *importDoc, flag.Arg(0))
		if initialDir == "" {
			initialDoc = buildInitialDoc(*newDoc, *newDocx, *newMD, *importDoc, flag.Arg(0))
		}
	}

	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		log.Fatalf("embed dist: %v", err)
	}

	if *serve != "" {
		serveOnly(dist, *serve, initialDoc, initialDir, initialWeb, hasInitialWeb)
		return
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatalf("listen: %v", err)
	}
	url := fmt.Sprintf("http://%s", ln.Addr().String())

	nativeInitAppDelegate(openQueue.enqueue)
	nativeSetOpenURLHandler(func(raw string) {
		if item, ok := parsePageyProtocolURL(raw); ok {
			openQueue.enqueueURL(item)
		}
	})
	defer nativeSetOpenURLHandler(nil)

	customWin := nativeCreateWindow()
	var w webview.WebView
	if customWin != nil {
		w = webview.NewWindow(false, customWin)
	} else {
		w = webview.New(false)
	}
	defer w.Destroy()
	defer nativeDestroyAllWebTabs(w.Window())
	nativeSetMenuActionHandler(func(action string) {
		if action == "" {
			return
		}
		w.Dispatch(func() {
			w.Eval(fmt.Sprintf("window.__pageyMenuAction && window.__pageyMenuAction(%q)", action))
		})
	})
	defer nativeSetMenuActionHandler(nil)
	nativeSetWebTabEventHandler(func(evJSON string) {
		if evJSON == "" {
			return
		}
		w.Dispatch(func() {
			w.Eval("window.__pageyWebTabEvent && window.__pageyWebTabEvent(" + evJSON + ")")
		})
	})
	defer nativeSetWebTabEventHandler(nil)
	if hasInitialWeb {
		openQueue.enqueueURL(initialWeb)
	} else if initialDir != "" {
		openQueue.enqueue(initialDir)
	}
	openQueue.setWebView(w)
	defer openQueue.setWebView(nil)

	hooks := server.Hooks{
		Dispatch: w.Dispatch,
		OpenDialog: func() (string, error) {
			res := make(chan string, 1)
			w.Dispatch(func() { res <- nativeOpenDialog() })
			return <-res, nil
		},
		OpenFolderDialog: func() (string, error) {
			res := make(chan string, 1)
			w.Dispatch(func() { res <- nativeOpenFolderDialog() })
			return <-res, nil
		},
		SaveDialog: func(name string) (string, error) {
			res := make(chan string, 1)
			w.Dispatch(func() { res <- nativeSaveDialog(name) })
			return <-res, nil
		},
		OpenImageDialog: func() ([]string, error) {
			res := make(chan []string, 1)
			w.Dispatch(func() { res <- nativeOpenImageDialog() })
			return <-res, nil
		},
		OpenSingleImageDialog: func() (string, error) {
			res := make(chan string, 1)
			w.Dispatch(func() { res <- nativeOpenSingleImageDialog() })
			return <-res, nil
		},
		ListSystemFonts:  nativeListSystemFonts,
		ResolveFontFaces: nativeResolveFontFaces,
		SetWindowOpacity: func(op float64) {
			w.Dispatch(func() { nativeSetWindowOpacity(w.Window(), op) })
		},
		SetWindowCornerRadius: func(r float64) {
			w.Dispatch(func() { nativeSetWindowCornerRadius(w.Window(), r) })
		},
		ReadClipboardImagePaths: func() ([]string, error) {
			res := make(chan []string, 1)
			w.Dispatch(func() { res <- nativeReadClipboardImagePaths() })
			return <-res, nil
		},
		ReadClipboardImage: func() (*server.ClipboardImage, error) {
			type clipRes struct {
				name string
				ext  string
				data []byte
			}
			res := make(chan clipRes, 1)
			w.Dispatch(func() {
				n, e, d := nativeReadClipboardImage()
				res <- clipRes{name: n, ext: e, data: d}
			})
			r := <-res
			if len(r.data) == 0 {
				return nil, nil
			}
			return &server.ClipboardImage{Name: r.name, Ext: r.ext, Data: r.data}, nil
		},
		ConvertImageToPNG: func(path string) ([]byte, error) {
			res := make(chan []byte, 1)
			w.Dispatch(func() { res <- nativeConvertImageToPNG(path) })
			return <-res, nil
		},
		SetTitle: func(title string) {
			if title == "" {
				title = "Pagey"
			}
			w.Dispatch(func() { w.SetTitle(title) })
		},
		DrainPendingOpens:    openQueue.drain,
		DrainPendingWebOpens: openQueue.drainURLs,
		RevealFile:           revealInFileManager,
		OpenExternalURL:      openExternalURL,
		WebTabs:              newNativeWebTabHooks(w.Window()),
		Quit:                 func() { w.Terminate() },
	}

	go func() {
		if err := http.Serve(ln, server.New(dist, false, initialDoc, hooks)); err != nil {
			log.Fatalf("http: %v", err)
		}
	}()

	if initialDoc != nil {
		w.SetTitle(initialDoc.Name + " — Pagey")
	} else {
		w.SetTitle("Pagey")
	}
	w.SetSize(1280, 840, webview.HintNone)
	nativeConfigureWindow(w.Window(), func(full bool) {
		val := "0"
		if full {
			val = "1"
		}
		w.Dispatch(func() {
			w.Eval("document.documentElement.dataset.macosFullscreen = '" + val + "';")
		})
	})
	nativeSetWindowCornerRadius(w.Window(), server.WindowCornerRadiusForStyle(server.DefaultInitialUiStyle()))
	if initOp := server.DefaultInitialBgOpacity(); initOp < 0.995 {
		nativeSetWindowOpacity(w.Window(), initOp)
	}
	w.Init("document.documentElement.dataset.macosTitlebar = '1';")
	_ = w.Bind("__pageyStartDrag", func() { w.Dispatch(func() { nativeStartWindowDrag(w.Window()) }) })
	_ = w.Bind("__pageyZoomWindow", func() { w.Dispatch(func() { nativeZoomWindow(w.Window()) }) })
	_ = w.Bind("__pageyMinimizeWindow", func() { w.Dispatch(func() { nativeMinimizeWindow(w.Window()) }) })
	_ = w.Bind("__pageyCloseWindow", func() { w.Dispatch(func() { nativeCloseWindow(w.Window()) }) })
	_ = w.Bind("__pageyToggleFullScreen", func() { w.Dispatch(func() { nativeToggleFullScreen(w.Window()) }) })
	_ = w.Bind("__pageyFocusWindow", func() { w.Dispatch(func() { nativeFocusWindow(w.Window()) }) })
	w.Navigate(url)
	w.Dispatch(nativeSetAppIcon)
	w.Dispatch(func() { nativeWarmupWebTabs(w.Window()) })
	w.Run()
}

// serveOnly runs the HTTP API + static frontend without a window (headless).
func serveOnly(dist fs.FS, addr string, initial *office.Doc, initialDir string, initialWeb server.PendingWebOpen, hasInitialWeb bool) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatalf("listen %s: %v", addr, err)
	}
	fmt.Printf("serving http://%s\n", displayAddr(ln.Addr().String()))
	hooks := server.Hooks{
		ListSystemFonts:  nativeListSystemFonts,
		ResolveFontFaces: nativeResolveFontFaces,
		RevealFile:       revealInFileManager,
		OpenExternalURL:  openExternalURL,
		ConvertImageToPNG: func(path string) ([]byte, error) {
			return nativeConvertImageToPNG(path), nil
		},
	}
	if initialDir != "" {
		hooks.DrainPendingOpens = oneShotPendingOpens(initialDir)
	}
	if hasInitialWeb {
		hooks.DrainPendingWebOpens = oneShotPendingWebOpens(initialWeb)
	}
	log.Fatal(http.Serve(ln, server.New(dist, true, initial, hooks)))
}

func openExternalURL(rawURL string) error {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return fmt.Errorf("invalid url: %w", err)
	}
	scheme := strings.ToLower(parsed.Scheme)
	if (scheme != "http" && scheme != "https") || parsed.Host == "" {
		return fmt.Errorf("unsupported url scheme: %q", parsed.Scheme)
	}
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", parsed.String()).Run()
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", parsed.String()).Run()
	default:
		return exec.Command("xdg-open", parsed.String()).Run()
	}
}

func parsePageyProtocolURL(raw string) (server.PendingWebOpen, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return server.PendingWebOpen{}, false
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return server.PendingWebOpen{}, false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme == "http" || scheme == "https" {
		cleaned, _, err := server.NormalizeWebURL(trimmed)
		if err != nil {
			return server.PendingWebOpen{}, false
		}
		return server.PendingWebOpen{URL: cleaned}, true
	}
	if scheme != "pagey" {
		return server.PendingWebOpen{}, false
	}
	action := strings.ToLower(strings.Trim(u.Host+u.Path, "/"))
	q := u.Query()
	target := strings.TrimSpace(q.Get("url"))
	if target == "" {
		return server.PendingWebOpen{}, false
	}
	if action != "" && action != "open" && action != "web" {
		return server.PendingWebOpen{}, false
	}
	cleaned, _, err := server.NormalizeWebURL(target)
	if err != nil {
		return server.PendingWebOpen{}, false
	}
	return server.PendingWebOpen{
		URL:   cleaned,
		Group: strings.TrimSpace(q.Get("group")),
		Title: strings.TrimSpace(q.Get("title")),
	}, true
}

func resolveInitialWebURL(newDoc, newDocx, newMD, importDoc bool, arg string) (server.PendingWebOpen, bool) {
	if newDoc || newDocx || newMD || importDoc || arg == "" {
		return server.PendingWebOpen{}, false
	}
	return parsePageyProtocolURL(arg)
}

func oneShotPendingWebOpens(item server.PendingWebOpen) func() []server.PendingWebOpen {
	var mu sync.Mutex
	sent := false
	return func() []server.PendingWebOpen {
		mu.Lock()
		defer mu.Unlock()
		if sent || item.URL == "" {
			return nil
		}
		sent = true
		return []server.PendingWebOpen{item}
	}
}

func revealInFileManager(path string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", "-R", path).Run()
	case "windows":
		return exec.Command("explorer", "/select,"+path).Run()
	default:
		target := filepath.Dir(path)
		if info, err := os.Stat(path); err == nil && info.IsDir() {
			target = path
		}
		return exec.Command("xdg-open", target).Run()
	}
}

// resolveInitialDir returns the absolute path when the positional launch arg
// points to an existing directory (and no --new*/--import flags override it).
func resolveInitialDir(newDoc, newDocx, newMD, importDoc bool, path string) string {
	if newDoc || newDocx || newMD || importDoc || path == "" {
		return ""
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return ""
	}
	info, err := os.Stat(abs)
	if err != nil || !info.IsDir() {
		return ""
	}
	return abs
}

func oneShotPendingOpens(path string) func() []string {
	var mu sync.Mutex
	pending := path
	return func() []string {
		mu.Lock()
		defer mu.Unlock()
		if pending == "" {
			return nil
		}
		out := []string{pending}
		pending = ""
		return out
	}
}

// buildInitialDoc constructs the doc this instance starts with, per the
// launch flags: --new → blank xlsx; --new-docx → blank docx; --new-md →
// blank markdown; --import PATH → loaded with Path "" (temp import, save-as
// required); plain PATH → loaded; none → nil. Directories and load failures
// degrade to nil (welcome screen).
func buildInitialDoc(newDoc, newDocx, newMD, importDoc bool, path string) *office.Doc {
	if newDoc {
		return office.BlankXLSX()
	}
	if newDocx {
		return office.BlankDOCX()
	}
	if newMD {
		return office.BlankMD()
	}
	if path == "" {
		return nil
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		log.Printf("goffice: resolve %q: %v", path, err)
		return nil
	}
	if info, err := os.Stat(abs); err == nil && info.IsDir() {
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
