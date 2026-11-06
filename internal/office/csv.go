package office

import (
	"encoding/csv"
	"io"
	"os"
)

func loadCSV(r io.Reader, name, path string) (*Doc, error) {
	cr := csv.NewReader(r)
	cr.FieldsPerRecord = -1
	cr.LazyQuotes = true
	recs, err := cr.ReadAll()
	if err != nil {
		return nil, err
	}
	cells := make([][]Cell, len(recs))
	for i, rec := range recs {
		row := make([]Cell, len(rec))
		for j, s := range rec {
			row[j].V = s
		}
		cells[i] = row
	}
	if len(cells) == 0 {
		cells = [][]Cell{{}}
	}
	return &Doc{
		Kind:   KindCSV,
		Name:   name,
		Path:   path,
		Sheets: []Sheet{{Name: "Sheet1", Cells: cells}},
	}, nil
}

func saveCSVFile(doc *Doc, savePath string) error {
	fp, err := os.Create(savePath)
	if err != nil {
		return err
	}
	defer fp.Close()
	cw := csv.NewWriter(fp)
	if len(doc.Sheets) > 0 {
		for _, row := range doc.Sheets[0].Cells {
			rec := make([]string, len(row))
			for i, c := range row {
				rec[i] = c.V
			}
			if err := cw.Write(rec); err != nil {
				return err
			}
		}
	}
	cw.Flush()
	return cw.Error()
}
