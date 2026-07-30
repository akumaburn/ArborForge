package api

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync"

	"arborforge/internal/auth"
)

type ratingsStore struct {
	mu   sync.RWMutex
	data map[string]int
	path string
}

var ratings = &ratingsStore{
	data: make(map[string]int),
}

func InitRatings(dir string) {
	os.MkdirAll(dir, 0755)
	ratings.path = filepath.Join(dir, "ratings.json")
	data, err := os.ReadFile(ratings.path)
	if err != nil {
		if !os.IsNotExist(err) {
			log.Printf("warning: failed to read ratings file: %v", err)
		}
		return
	}
	ratings.mu.Lock()
	defer ratings.mu.Unlock()
	if err := json.Unmarshal(data, &ratings.data); err != nil {
		log.Printf("warning: failed to parse ratings file: %v", err)
		ratings.data = make(map[string]int)
	}
}

func (r *ratingsStore) save() {
	r.mu.RLock()
	data, err := json.MarshalIndent(r.data, "", "  ")
	r.mu.RUnlock()
	if err != nil {
		log.Printf("error: failed to marshal ratings: %v", err)
		return
	}
	if err := os.WriteFile(r.path, data, 0644); err != nil {
		log.Printf("error: failed to write ratings file: %v", err)
	}
}

func GetRating(path string) int {
	ratings.mu.RLock()
	defer ratings.mu.RUnlock()
	return ratings.data[path]
}

func SetRating(path string, rating int) {
	ratings.mu.Lock()
	if rating <= 0 {
		delete(ratings.data, path)
	} else if rating > 100 {
		ratings.data[path] = 100
	} else {
		ratings.data[path] = rating
	}
	ratings.mu.Unlock()
	ratings.save()
}

func RatingsEndpoint(auth *auth.Manager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			var req struct {
				Path   string `json:"path"`
				Rating int    `json:"rating"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				WriteJSON(w, http.StatusBadRequest, APIResponse{
					Success: false, Error: "invalid request",
				})
				return
			}
			if req.Rating < 0 || req.Rating > 100 {
				WriteJSON(w, http.StatusBadRequest, APIResponse{
					Success: false, Error: "rating must be 0-100",
				})
				return
			}
			SetRating(req.Path, req.Rating)
			WriteJSON(w, http.StatusOK, APIResponse{Success: true})
			return
		}

		path := r.URL.Query().Get("path")
		if path != "" {
			WriteJSON(w, http.StatusOK, APIResponse{
				Success: true,
				Data:    map[string]interface{}{"rating": GetRating(path)},
			})
			return
		}

		ratings.mu.RLock()
		data := make(map[string]int, len(ratings.data))
		for k, v := range ratings.data {
			data[k] = v
		}
		ratings.mu.RUnlock()
		WriteJSON(w, http.StatusOK, APIResponse{
			Success: true,
			Data:    data,
		})
	}
}
