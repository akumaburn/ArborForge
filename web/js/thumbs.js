/* Thumbnail support for large folders.

   Image thumbnails — and video frames when the server has ffmpeg — come from
   /api/thumb, which caches in RAM, on disk, and (via a versioned URL) in the
   browser. ThumbCache below only holds frames this browser had to capture
   itself, and ThumbQueue makes sure that work happens for tiles the user can
   actually see, a few at a time.

   Depends on globals from app.js: API. */

var THUMB_CAPTURE_WIDTH = 256;
var THUMB_CAPTURE_QUALITY = 0.72;
var THUMB_CAPTURE_TIMEOUT = 15000;
var THUMB_CACHE_MAX = 800;
var THUMB_QUEUE_CONCURRENCY = 3;
var THUMB_QUEUE_MARGIN = '400px';

const ThumbCache = {
  max: THUMB_CACHE_MAX,
  entries: {}, // key -> object URL
  order: [],   // keys, least recently used first
  pending: {}, // key -> Promise

  /* Keyed by content identity so a replaced file never shows its old frame. */
  key: function(file) {
    return file.path + '|' + (file.modTime || '') + '|' + (file.size || 0);
  },

  get: function(file) {
    if (!file) return null;
    var key = this.key(file);
    var url = this.entries[key];
    if (!url) return null;
    this.touch(key);
    return url;
  },

  touch: function(key) {
    var at = this.order.indexOf(key);
    if (at >= 0) this.order.splice(at, 1);
    this.order.push(key);
  },

  put: function(key, url) {
    this.entries[key] = url;
    this.touch(key);
    while (this.order.length > this.max) {
      var evicted = this.order.shift();
      var stale = this.entries[evicted];
      delete this.entries[evicted];
      if (stale && stale.indexOf('blob:') === 0) URL.revokeObjectURL(stale);
    }
  },

  size: function() { return this.order.length; },

  /* Grabs a frame from a video with a canvas. Resolves to an object URL, or
     null when the browser cannot decode the file. */
  capture: function(file) {
    if (!file) return Promise.resolve(null);
    var key = this.key(file);
    if (this.entries[key]) { this.touch(key); return Promise.resolve(this.entries[key]); }
    if (this.pending[key]) return this.pending[key];

    var self = this;
    var promise = new Promise(function(resolve) {
      var video = document.createElement('video');
      var settled = false;

      function finish(url) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeAttribute('src');
        video.load();
        delete self.pending[key];
        if (url) self.put(key, url);
        resolve(url || null);
      }

      var timer = setTimeout(function() { finish(null); }, THUMB_CAPTURE_TIMEOUT);

      function draw() {
        if (!video.videoWidth) { finish(null); return; }
        var w = THUMB_CAPTURE_WIDTH;
        var h = Math.max(1, Math.round(w * video.videoHeight / video.videoWidth));
        var canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(video, 0, 0, w, h);
        if (canvas.toBlob) {
          canvas.toBlob(function(blob) {
            finish(blob ? URL.createObjectURL(blob) : null);
          }, 'image/jpeg', THUMB_CAPTURE_QUALITY);
        } else {
          finish(canvas.toDataURL('image/jpeg', THUMB_CAPTURE_QUALITY));
        }
      }

      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      video.addEventListener('error', function() { finish(null); });
      video.addEventListener('seeked', draw, { once: true });
      video.addEventListener('loadeddata', function() {
        /* Seeking a hair into the clip skips the black frame many encoders
           start with; a clip too short to seek is drawn where it is. */
        try {
          video.currentTime = Math.min(0.04, (video.duration || 1) / 2);
        } catch (e) {
          draw();
        }
      }, { once: true });
      video.src = API.streamUrl(file.path);
    });

    this.pending[key] = promise;
    return promise;
  },
};

const ThumbQueue = {
  /* create({ root, concurrency, rootMargin }) -> { watch(img, file), stop() }
     Captures frames only for images scrolled near the viewport, a few at a
     time, so a folder of thousands does not open thousands of decoders. */
  create: function(options) {
    var opts = options || {};
    var concurrency = opts.concurrency || THUMB_QUEUE_CONCURRENCY;
    var queue = [];
    var waiting = new Map(); // img -> file, registered but not yet visible
    var active = 0;
    var stopped = false;
    var observer = null;

    function pump() {
      while (!stopped && active < concurrency && queue.length > 0) {
        run(queue.shift());
      }
    }

    function run(job) {
      if (!job.img.isConnected) { pump(); return; }
      active++;
      ThumbCache.capture(job.file).then(function(url) {
        active--;
        if (!stopped && url && job.img.isConnected) job.img.src = url;
        pump();
      }, function() {
        active--;
        pump();
      });
    }

    if ('IntersectionObserver' in window) {
      observer = new IntersectionObserver(function(records) {
        records.forEach(function(rec) {
          if (!rec.isIntersecting) return;
          observer.unobserve(rec.target);
          var file = waiting.get(rec.target);
          waiting.delete(rec.target);
          if (file) queue.push({ img: rec.target, file: file });
        });
        pump();
      }, { root: opts.root || null, rootMargin: opts.rootMargin || THUMB_QUEUE_MARGIN });
    }

    return {
      watch: function(img, file) {
        if (stopped || !img || !file) return;
        var cached = ThumbCache.get(file);
        if (cached) { img.src = cached; return; }
        if (!observer) {
          queue.push({ img: img, file: file });
          pump();
          return;
        }
        waiting.set(img, file);
        observer.observe(img);
      },
      stop: function() {
        stopped = true;
        queue.length = 0;
        waiting.clear();
        if (observer) { observer.disconnect(); observer = null; }
      },
    };
  },
};
