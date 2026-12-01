package server

import (
	"encoding/json"
	"net/http"
)

// GET /api/webhistory → WebHistorySnapshot
func (s *server) handleWebHistoryGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.webhistory.Get())
}

// POST /api/webhistory/visit RecordWebHistoryReq → {"entry", "skipped", "retentionDays"}
func (s *server) handleWebHistoryVisit(w http.ResponseWriter, r *http.Request) {
	var req RecordWebHistoryReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	entry, retentionDays, skipped, err := s.webhistory.Record(req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entry":         entry,
		"skipped":       skipped,
		"retentionDays": retentionDays,
	})
}

// POST /api/webhistory/delete {"id"?, "day"?, "all"?} → WebHistorySnapshot
func (s *server) handleWebHistoryDelete(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID  string `json:"id"`
		Day string `json:"day"`
		All bool   `json:"all"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, s.webhistory.Delete(body.ID, body.Day, body.All))
}
