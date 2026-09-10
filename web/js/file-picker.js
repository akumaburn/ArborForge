/* Media file picker: browse folders and pick a single image or video.
   Depends on globals from app.js: API, ThumbCache, Toast, escapeHtml, escapeAttr,
   formatSize, renderScore, isVideoFile, isMediaFile. */

var PICKER_THUMB_CONCURRENCY = 3;
var PICKER_MAX_TILES = 300;

const FilePicker = {
  /* options: { title, startPath, excludePath, onPick(file), onCancel() } */
  open: function(options) {
    var opts = options || {};
    var onPick = opts.onPick || function() {};
    var onCancel = opts.onCancel || function() {};
    var excludePath = opts.excludePath || '';

    var overlay = document.createElement('div');
    overlay.className = 'dialog-overlay picker-overlay';
    overlay.innerHTML =
      '<div class="picker-card">' +
        '<div class="picker-head">' +
          '<h3 class="picker-title">' + escapeHtml(opts.title || 'Select a file') + '</h3>' +
          '<div class="spacer"></div>' +
          '<input type="text" class="picker-filter" placeholder="Filter by name..." autocomplete="off">' +
          '<button class="btn" data-act="up" title="Parent folder">&#x2191;</button>' +
          '<button class="btn" data-act="cancel" title="Cancel (Esc)">&times;</button>' +
        '</div>' +
        '<div class="picker-crumbs"></div>' +
        '<div class="picker-body"></div>' +
      '</div>';
    document.body.appendChild(overlay);

    var crumbs = overlay.querySelector('.picker-crumbs');
    var body = overlay.querySelector('.picker-body');
    var filterInput = overlay.querySelector('.picker-filter');

    var currentPath = opts.startPath || '/';
    var folders = [];
    var mediaFiles = [];
    var filterText = '';
    var requestId = 0;
    var closed = false;
    var observer = null;
    var thumbQueue = [];
    var thumbActive = 0;

    function close(cancelled) {
      if (closed) return;
      closed = true;
      stopThumbs();
      document.removeEventListener('keydown', keyHandler);
      overlay.remove();
      if (cancelled) onCancel();
    }

    function pick(file) {
      if (closed || !file) return;
      close(false);
      onPick(file);
    }

    /* ---------- thumbnails ---------- */

    function stopThumbs() {
      thumbQueue.length = 0;
      if (observer) { observer.disconnect(); observer = null; }
    }

    function runThumbJob(job) {
      thumbActive++;
      ThumbCache.generateVideoThumb(job.path).then(function(url) {
        thumbActive--;
        if (!closed && url && job.img.isConnected) job.img.src = url;
        pumpThumbs();
      }, function() {
        thumbActive--;
        pumpThumbs();
      });
    }

    function pumpThumbs() {
      while (!closed && thumbActive < PICKER_THUMB_CONCURRENCY && thumbQueue.length > 0) {
        runThumbJob(thumbQueue.shift());
      }
    }

    /* Video thumbnails are captured in the browser, so only do it for tiles
       the user can actually see. */
    function observeThumbs() {
      var pending = body.querySelectorAll('img[data-vpath]');
      if (pending.length === 0) return;
      if (!('IntersectionObserver' in window)) {
        pending.forEach(function(img) { thumbQueue.push({ img: img, path: img.dataset.vpath }); });
        pumpThumbs();
        return;
      }
      observer = new IntersectionObserver(function(records) {
        records.forEach(function(rec) {
          if (!rec.isIntersecting) return;
          observer.unobserve(rec.target);
          thumbQueue.push({ img: rec.target, path: rec.target.dataset.vpath });
        });
        pumpThumbs();
      }, { root: body, rootMargin: '200px' });
      pending.forEach(function(img) { observer.observe(img); });
    }

    /* ---------- rendering ---------- */

    function renderCrumbs() {
      var parts = currentPath.split('/').filter(Boolean);
      var html = '<button class="picker-crumb" data-path="/" title="Root">&#x1F3E0;</button>';
      var acc = '';
      for (var i = 0; i < parts.length; i++) {
        acc += '/' + parts[i];
        html += '<span class="picker-crumb-sep">/</span>' +
          '<button class="picker-crumb" data-path="' + escapeAttr(acc) + '">' + escapeHtml(parts[i]) + '</button>';
      }
      crumbs.innerHTML = html;
      crumbs.querySelectorAll('.picker-crumb').forEach(function(btn) {
        btn.onclick = function() { load(btn.dataset.path); };
      });
    }

    function matchesFilter(name) {
      return filterText === '' || name.toLowerCase().indexOf(filterText) >= 0;
    }

    function folderHtml(f) {
      return '<button class="picker-folder" data-path="' + escapeAttr(f.path) + '">' +
        '<span class="folder-icon">&#x1F4C1;</span>' +
        '<span class="folder-name">' + escapeHtml(f.name) + '</span>' +
      '</button>';
    }

    function tileHtml(f) {
      var isCurrent = f.path === excludePath;
      var isVideo = isVideoFile(f);
      var cached = isVideo ? ThumbCache.get(f.path) : null;
      var src = cached || API.thumbnail(f.path, 256);
      var capture = isVideo && !cached ? ' data-vpath="' + escapeAttr(f.path) + '"' : '';
      return '<button class="picker-tile' + (isCurrent ? ' is-current' : '') + '"' +
          ' data-path="' + escapeAttr(f.path) + '"' + (isCurrent ? ' disabled' : '') +
          ' title="' + escapeAttr(f.name) + '">' +
        '<span class="tile-thumb">' +
          '<img src="' + escapeAttr(src) + '" alt=""' + capture + ' loading="lazy">' +
          (isVideo ? '<span class="tile-kind">&#x25B6;</span>' : '') +
        '</span>' +
        '<span class="tile-name">' + escapeHtml(f.name) + '</span>' +
        '<span class="tile-meta">' + formatSize(f.size) + renderScore(f.rating) +
          (isCurrent ? '<em class="tile-current">in player</em>' : '') +
        '</span>' +
      '</button>';
    }

    function renderEntries() {
      stopThumbs();
      var visibleFolders = folders.filter(function(f) { return matchesFilter(f.name); });
      var visibleFiles = mediaFiles.filter(function(f) { return matchesFilter(f.name); });

      var html = '';
      if (visibleFolders.length > 0) {
        html += '<div class="picker-group">Folders</div>' +
          '<div class="picker-folders">' + visibleFolders.map(folderHtml).join('') + '</div>';
      }
      if (visibleFiles.length > 0) {
        var shown = visibleFiles.slice(0, PICKER_MAX_TILES);
        html += '<div class="picker-group">Images &amp; videos <span>' + visibleFiles.length + '</span></div>' +
          '<div class="picker-grid">' + shown.map(tileHtml).join('') + '</div>';
        if (shown.length < visibleFiles.length) {
          html += '<div class="picker-status">Showing the first ' + shown.length + ' of ' +
            visibleFiles.length + ' \u2014 filter by name to narrow it down</div>';
        }
      }
      if (visibleFolders.length === 0 && visibleFiles.length === 0) {
        html += '<div class="picker-status">' +
          (filterText ? 'Nothing matches "' + escapeHtml(filterText) + '"' : 'No images or videos in this folder') +
        '</div>';
      }
      body.innerHTML = html;
      body.scrollTop = 0;

      body.querySelectorAll('.picker-folder').forEach(function(btn) {
        btn.onclick = function() { load(btn.dataset.path); };
      });
      body.querySelectorAll('.picker-tile').forEach(function(btn) {
        btn.onclick = function() {
          var file = mediaFiles.filter(function(f) { return f.path === btn.dataset.path; })[0];
          pick(file);
        };
      });

      observeThumbs();
    }

    /* ---------- navigation ---------- */

    function load(path) {
      var id = ++requestId;
      currentPath = path || '/';
      stopThumbs();
      renderCrumbs();
      body.innerHTML = '<div class="picker-status">Loading...</div>';

      API.list(currentPath, 'name', 'asc').then(function(res) {
        if (closed || id !== requestId) return;
        if (!res || !res.success) {
          folders = [];
          mediaFiles = [];
          body.innerHTML = '<div class="picker-status error">' +
            escapeHtml((res && res.error) || 'Failed to open folder') + '</div>';
          return;
        }
        var all = res.data.files || [];
        folders = all.filter(function(f) { return f.isDir; });
        mediaFiles = all.filter(function(f) { return !f.isDir && isMediaFile(f); });
        renderEntries();
      }, function() {
        if (closed || id !== requestId) return;
        body.innerHTML = '<div class="picker-status error">Failed to open folder</div>';
      });
    }

    function goUp() {
      if (currentPath === '/') return;
      var parent = currentPath.substring(0, currentPath.lastIndexOf('/'));
      load(parent || '/');
    }

    /* ---------- wiring ---------- */

    overlay.querySelector('[data-act="cancel"]').onclick = function() { close(true); };
    overlay.querySelector('[data-act="up"]').onclick = goUp;
    overlay.onclick = function(e) { if (e.target === overlay) close(true); };

    var filterTimeout = null;
    filterInput.oninput = function() {
      clearTimeout(filterTimeout);
      filterTimeout = setTimeout(function() {
        filterText = filterInput.value.trim().toLowerCase();
        renderEntries();
      }, 150);
    };
    filterInput.onkeydown = function(e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(true); return; }
      if (e.key !== 'Enter') return;
      var matches = mediaFiles.filter(function(f) { return matchesFilter(f.name) && f.path !== excludePath; });
      if (matches.length === 1) pick(matches[0]);
    };

    var keyHandler = function(e) {
      var tag = e.target ? e.target.tagName : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Escape') { e.stopPropagation(); close(true); }
      if (e.key === 'Backspace') { e.preventDefault(); goUp(); }
    };
    document.addEventListener('keydown', keyHandler);

    load(currentPath);
    filterInput.focus();
  },
};
