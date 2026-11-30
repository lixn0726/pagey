package office

import (
	"bufio"
	"encoding/csv"
	"io"
	"os"
)

const csvSlabSize = 4096

func loadCSV(r io.Reader, name, path string) (*Doc, error) {
	cr := csv.NewReader(r)
	cr.FieldsPerRecord = -1
	cr.LazyQuotes = true
	cr.ReuseRecord = true

	var slab []Cell
	allocRow := func(n int) []Cell {
		if n == 0 {
			return []Cell{}
		}
		if len(slab) < n {
			capSize := csvSlabSize
			if n > capSize {
				capSize = n
			}
			slab = make([]Cell, capSize)
		}
		row := slab[:n:n]
		slab = slab[n:]
		return row
	}

	var cells [][]Cell
	maxCols := 0
	for {
		rec, err := cr.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		row := allocRow(len(rec))
		for j, s := range rec {
			row[j].V = s
		}
		cells = append(cells, row)
		if len(rec) > maxCols {
			maxCols = len(rec)
		}
	}
	if len(cells) == 0 {
		cells = [][]Cell{{}}
	} else if maxCols > 0 {
		for i, row := range cells {
			if len(row) < maxCols {
				padded := allocRow(maxCols)
				copy(padded, row)
				cells[i] = padded
			}
		}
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
	closed := false
	defer func() {
		if !closed {
			fp.Close()
		}
	}()

	bw := bufio.NewWriterSize(fp, 64<<10)
	cw := csv.NewWriter(bw)
	if len(doc.Sheets) > 0 {
		cells := doc.Sheets[0].Cells
		maxCols := 0
		for _, row := range cells {
			if len(row) > maxCols {
				maxCols = len(row)
			}
		}
		rec := make([]string, 0, maxCols)
		for _, row := range cells {
			rec = rec[:0]
			for _, c := range row {
				rec = append(rec, c.V)
			}
			if err := cw.Write(rec); err != nil {
				return err
			}
		}
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		return err
	}
	if err := bw.Flush(); err != nil {
		return err
	}
	closed = true
	return fp.Close()
}
