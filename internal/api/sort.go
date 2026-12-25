package api

import (
	"cmp"
	"path/filepath"
	"slices"
	"strings"
)

// sortFiles orders a listing in place by the sort and order query parameters:
// name (the default), size, date, type or rating, ascending unless order is
// "desc". Folders always come before files. Files without a rating come after
// the rated ones in both directions, since they have no score to rank. Equal
// entries fall back to name, then path, whatever the direction.
func sortFiles(files []FileInfo, sortBy, order string) {
	direction := 1
	if order == "desc" {
		direction = -1
	}

	slices.SortFunc(files, func(a, b FileInfo) int {
		if a.IsDir != b.IsDir {
			return trueFirst(a.IsDir)
		}
		if sortBy == "rating" && (a.Rating > 0) != (b.Rating > 0) {
			return trueFirst(a.Rating > 0)
		}
		return cmp.Or(
			direction*compareBy(sortBy, a, b),
			compareNames(a, b),
			cmp.Compare(a.Path, b.Path),
		)
	})
}

func compareBy(sortBy string, a, b FileInfo) int {
	switch sortBy {
	case "size":
		return cmp.Compare(a.Size, b.Size)
	case "date":
		return cmp.Compare(a.ModTime, b.ModTime)
	case "type":
		return cmp.Compare(strings.ToLower(filepath.Ext(a.Name)), strings.ToLower(filepath.Ext(b.Name)))
	case "rating":
		return cmp.Compare(a.Rating, b.Rating)
	default:
		return compareNames(a, b)
	}
}

func compareNames(a, b FileInfo) int {
	return cmp.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
}

// trueFirst is the comparison result for two entries that differ in a yes/no
// property, given whether the first one has it.
func trueFirst(firstHasIt bool) int {
	if firstHasIt {
		return -1
	}
	return 1
}
