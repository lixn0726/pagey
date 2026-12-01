package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
)

var validWebTabActions = map[string]struct{}{
	"back":       {},
	"forward":    {},
	"reload":     {},
	"stop":       {},
	"navigate":   {},
	"zoom":       {},
	"find":       {},
	"clear-find": {},
	"focus":      {},
	"close":      {},
}

func validateStrictHTTPURL(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", ErrInvalidWebURL
	}
	u, err := url.Parse(s)
	if err != nil {
		return "", ErrInvalidWebURL
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", ErrInvalidWebURL
	}
	if u.Host == "" || u.Hostname() == "" {
		return "", ErrInvalidWebURL
	}
	u.Scheme = scheme
	return u.String(), nil
}

func writeWebDocsErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrWebDocNotFound), errors.Is(err, ErrGroupNotFound):
		writeErr(w, http.StatusNotFound, err)
	case errors.Is(err, ErrGroupExists):
		writeErr(w, http.StatusConflict, err)
	default:
		writeErr(w, http.StatusBadRequest, err)
	}
}

// GET /api/webdocs → WebDocsLibrary
func (s *server) handleWebDocsGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.webdocs.Get())
}

// POST /api/webdocs/visit VisitWebDocReq → {"item", "library"} | {"skipped": true, "library"}
func (s *server) handleWebDocsVisit(w http.ResponseWriter, r *http.Request) {
	var req VisitWebDocReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	item, lib, err := s.webdocs.RecordVisit(req)
	if err != nil {
		if errors.Is(err, ErrTransientURL) || (req.UpdateTitleOnly && errors.Is(err, ErrWebDocNotFound)) {
			writeJSON(w, http.StatusOK, map[string]any{
				"skipped": true,
				"library": s.webdocs.Get(),
			})
			return
		}
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"item":    item,
		"library": lib,
	})
}

// POST /api/webdocs/update UpdateWebDocReq → {"item", "library"}
func (s *server) handleWebDocsUpdate(w http.ResponseWriter, r *http.Request) {
	var req UpdateWebDocReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	item, lib, err := s.webdocs.UpdateItem(req)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"item":    item,
		"library": lib,
	})
}

// POST /api/webdocs/delete {"id"?, "clearHistory"?} → WebDocsLibrary
func (s *server) handleWebDocsDelete(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID           string `json:"id"`
		ClearHistory bool   `json:"clearHistory"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if body.ClearHistory {
		lib, err := s.webdocs.ClearUncategorizedHistory()
		if err != nil {
			writeWebDocsErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, lib)
		return
	}
	lib, err := s.webdocs.DeleteItem(body.ID)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, lib)
}

// POST /api/webdocs/groups/create {"name", "color"?} → {"group", "library"}
func (s *server) handleWebDocsGroupCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name  string `json:"name"`
		Color string `json:"color"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	grp, lib, err := s.webdocs.CreateGroup(body.Name, body.Color)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"group":   grp,
		"library": lib,
	})
}

// POST /api/webdocs/groups/update {"id", "name"?, "color"?} → {"group", "library"}
func (s *server) handleWebDocsGroupUpdate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID    string  `json:"id"`
		Name  *string `json:"name"`
		Color *string `json:"color"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	grp, lib, err := s.webdocs.UpdateGroup(body.ID, body.Name, body.Color)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"group":   grp,
		"library": lib,
	})
}

// POST /api/webdocs/groups/delete {"id"} → WebDocsLibrary
func (s *server) handleWebDocsGroupDelete(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	lib, err := s.webdocs.DeleteGroup(body.ID)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, lib)
}

// POST /api/open-external {"url"} → {}
func (s *server) handleOpenExternal(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	u, err := validateStrictHTTPURL(body.URL)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if s.headless || s.hooks.OpenExternalURL == nil {
		writeErrMsg(w, http.StatusBadRequest, "no window")
		return
	}
	if err := s.hooks.OpenExternalURL(u); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

func (s *server) webTabsSupported() bool {
	return !s.headless && s.hooks.WebTabs != nil
}

// GET /api/webtab/capabilities → {"supported": bool}
func (s *server) handleWebTabCapabilities(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"supported": s.webTabsSupported(),
	})
}

// POST /api/webtab/open WebTabOpenReq → {"supported": bool}
func (s *server) handleWebTabOpen(w http.ResponseWriter, r *http.Request) {
	var req WebTabOpenReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	req.TabID = strings.TrimSpace(req.TabID)
	if req.TabID == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing tabId")
		return
	}
	cleaned, _, err := NormalizeWebURL(req.URL)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	req.URL = cleaned
	if req.Width < 0 || req.Height < 0 {
		writeErrMsg(w, http.StatusBadRequest, "invalid bounds dimensions")
		return
	}
	if !req.HasBounds && (req.Width > 0 || req.Height > 0) {
		req.HasBounds = true
	}
	if !s.webTabsSupported() || s.hooks.WebTabs.Open == nil {
		writeJSON(w, http.StatusOK, map[string]any{"supported": false})
		return
	}
	if err := s.hooks.WebTabs.Open(req); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"supported": true})
}

// POST /api/webtab/bounds WebTabBounds → {}
func (s *server) handleWebTabBounds(w http.ResponseWriter, r *http.Request) {
	var bounds WebTabBounds
	if err := json.NewDecoder(r.Body).Decode(&bounds); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	bounds.TabID = strings.TrimSpace(bounds.TabID)
	if bounds.TabID == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing tabId")
		return
	}
	if bounds.Width < 0 || bounds.Height < 0 {
		writeErrMsg(w, http.StatusBadRequest, "invalid bounds dimensions")
		return
	}
	if !s.webTabsSupported() || s.hooks.WebTabs.SetBounds == nil {
		writeJSON(w, http.StatusOK, map[string]any{})
		return
	}
	if err := s.hooks.WebTabs.SetBounds(bounds); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

// POST /api/webtab/action WebTabAction → {}
func (s *server) handleWebTabAction(w http.ResponseWriter, r *http.Request) {
	var act WebTabAction
	if err := json.NewDecoder(r.Body).Decode(&act); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	act.TabID = strings.TrimSpace(act.TabID)
	act.Action = strings.TrimSpace(act.Action)
	if act.TabID == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing tabId")
		return
	}
	if _, ok := validWebTabActions[act.Action]; !ok {
		writeErrMsg(w, http.StatusBadRequest, "unsupported webtab action")
		return
	}
	if act.Action == "navigate" {
		cleaned, _, err := NormalizeWebURL(act.URL)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		act.URL = cleaned
	}
	if !s.webTabsSupported() || s.hooks.WebTabs.Action == nil {
		writeJSON(w, http.StatusOK, map[string]any{})
		return
	}
	if err := s.hooks.WebTabs.Action(act); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

// POST /api/webtab/suspend {"suspended": bool} → {"snapshots": map[string]string}
func (s *server) handleWebTabSuspend(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Suspended bool `json:"suspended"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if !s.webTabsSupported() || s.hooks.WebTabs.SetSuspend == nil {
		writeJSON(w, http.StatusOK, map[string]any{"snapshots": map[string]string{}})
		return
	}
	snapshots, err := s.hooks.WebTabs.SetSuspend(body.Suspended)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	if snapshots == nil {
		snapshots = map[string]string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"snapshots": snapshots})
}
