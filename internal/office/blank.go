package office

// BlankXLSX returns a new empty spreadsheet doc with no backing file
// (Path ""), so saving it requires save-as. The single sheet uses
// Name "" + NewName "Sheet1" — the same shape a UI-added sheet has on
// save (see docs/contract.md new-file save rule).
func BlankXLSX() *Doc {
	return &Doc{
		Kind: KindXLSX,
		Name: "未命名.xlsx",
		Path: "",
		Sheets: []Sheet{{
			Name:    "",
			NewName: "Sheet1",
			Cells:   [][]Cell{{}},
		}},
	}
}
