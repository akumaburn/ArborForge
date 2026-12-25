/* The server stamps each file with a version that changes whenever its
   contents could have. Media and thumbnail URLs carry it, so a file edited in
   place is fetched under a URL no cache has seen. Listings from an older
   server carry no stamp; mtime and size are the next best identity, and if
   even those are missing we send nothing and the server has the browser
   revalidate instead. */
function fileVersion(file) {
  if (!file) return '';
  if (file.version) return file.version;
  const stamp = file.modTime ? Date.parse(file.modTime) : 0;
  return stamp ? stamp + '-' + (file.size || 0) : '';
}

const API = {
  async request(method, path, body) {
    const opts = { method, headers: {} };
    if (body instanceof FormData) {
      opts.body = body;
    } else if (body) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(path, opts);
    const text = await res.text();
    try { return JSON.parse(text); } catch { return { success: false, error: text }; }
  },
  login(pw) { return this.request('POST', '/api/login', { password: pw }); },
  async check() {
    const res = await fetch('/api/check');
    const data = await res.json();
    return data.data?.authenticated || false;
  },
  logout() { return this.request('POST', '/api/logout'); },
  list(path, sort, order) {
    const p = new URLSearchParams({ path: path || '/' });
    if (sort) p.set('sort', sort);
    if (order) p.set('order', order);
    return this.request('GET', `/api/files?${p}`);
  },
  search(q, path, sort, order) {
    const p = new URLSearchParams({ q, path: path || '/' });
    if (sort) p.set('sort', sort);
    if (order) p.set('order', order);
    return this.request('GET', `/api/search?${p}`);
  },
  thumbnail(path, size, version) {
    const p = new URLSearchParams({ path, size: size || 256 });
    if (version) p.set('v', String(version));
    return `/api/thumb?${p}`;
  },
  /* Version-stamped, so the response is cacheable by the browser and a
     replaced file gets a new URL instead of a stale picture. */
  thumbFor(file, size) {
    return this.thumbnail(file.path, size, fileVersion(file));
  },
  streamUrl(path, version) {
    const p = new URLSearchParams({ path });
    if (version) p.set('v', version);
    return `/api/files/stream?${p}`;
  },
  /* Always prefer this over streamUrl() when a listing entry is at hand: the
     stamp is what lets an edited video replace the one the browser cached. */
  streamFor(file) { return this.streamUrl(file.path, fileVersion(file)); },
  downloadUrl(path) { return `/api/files/download?path=${encodeURIComponent(path)}`; },
  rename(pth, newName) { return this.request('POST', '/api/files/rename', { path: pth, newName }); },
  delete(paths, permanent) { return this.request('POST', '/api/files/delete', { paths, permanent }); },
  copy(paths, destination, action) {
    return this.request('POST', '/api/files/copy', { paths, destination, action });
  },
  mkdir(path, name) { return this.request('POST', '/api/files/mkdir', { path, name }); },
  upload(path, formData) { return this.request('POST', `/api/files/upload?path=${encodeURIComponent(path)}`, formData); },
  info(path) { return this.request('GET', `/api/files/info?path=${encodeURIComponent(path)}`); },
  mounts() { return this.request('GET', '/api/mounts'); },
};

const Kb = {
  bindings: {},
  init() {
    document.addEventListener('keydown', (e) => {
      const tag = e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      // Skip global shortcuts when a modal overlay is open
      if (document.querySelector('.modal-overlay, .mass-preview-overlay, .compare-overlay, .dialog-overlay')) return;
      const key = [];
      if (e.ctrlKey || e.metaKey) key.push('Ctrl');
      if (e.shiftKey) key.push('Shift');
      if (e.altKey) key.push('Alt');
      key.push(Kb.keyName(e.key));
      const combo = key.join('+');
      const handler = this.bindings[combo];
      if (handler) { e.preventDefault(); handler(e); }
    });
  },
  /* Browsers report a plain letter as lowercase even with Ctrl held, and the
     spacebar as " ", so normalise before matching the bound names. */
  keyName(key) {
    if (key === ' ') return 'Space';
    return key.length === 1 ? key.toUpperCase() : key;
  },
  bind(combo, fn) { this.bindings[combo] = fn; },
};

function formatSize(bytes) {
  if (bytes === 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0) + ' ' + units[i];
}

function formatDate(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function scoreColor(s) {
  if (s <= 0) return '';
  if (s < 25) return '#e74c3c';
  if (s < 50) return '#e67e22';
  if (s < 75) return '#f1c40f';
  return '#2ecc71';
}
function renderScore(rating) {
  if (!rating || rating <= 0) return '';
  return '<span class="score-badge" style="background:' + scoreColor(rating) + '">' + rating + '</span>';
}
/* For a .score-slot next to score buttons: always a badge, so the slot is
   never empty and the buttons beside it stay put. */
function renderScoreSlot(rating) {
  return renderScore(rating) || '<span class="score-badge score-none">&ndash;</span>';
}

function setFileRating(file, rating) {
  var clamped = Math.max(0, Math.min(100, rating));
  file.rating = clamped;
  return API.request('POST', '/api/ratings', { path: file.path, rating: clamped }).then(function(res) {
    if (!res || !res.success) Toast.error('Could not save score for ' + file.name);
    return res;
  }, function() {
    Toast.error('Could not save score for ' + file.name);
  });
}

function extIcon(name, isDir) {
  if (isDir) return '\uD83D\uDCC1';
  const ext = name.split('.').pop().toLowerCase();
  const icons = {
    jpg: '\uD83D\uDDBC', jpeg: '\uD83D\uDDBC', png: '\uD83D\uDDBC', gif: '\uD83C\uDFAC', webp: '\uD83D\uDDBC',
    svg: '\uD83C\uDFA8', bmp: '\uD83D\uDDBC', mp4: '\uD83C\uDFAC', webm: '\uD83C\uDFAC', mov: '\uD83C\uDFAC',
    avi: '\uD83C\uDFAC', mkv: '\uD83C\uDFAC', mp3: '\uD83C\uDFB5', wav: '\uD83C\uDFB5', flac: '\uD83C\uDFB5',
    pdf: '\uD83D\uDCC4', zip: '\uD83D\uDCE6', rar: '\uD83D\uDCE6', '7z': '\uD83D\uDCE6',
    tar: '\uD83D\uDCE6', gz: '\uD83D\uDCE6', txt: '\uD83D\uDCDD', md: '\uD83D\uDCDD',
    doc: '\uD83D\uDCC3', docx: '\uD83D\uDCC3',
  };
  return icons[ext] || '\uD83D\uDCC4';
}

function fileType(name) {
  const ext = name.split('.').pop().toLowerCase();
  const types = {
    jpg: 'Image', jpeg: 'Image', png: 'Image', gif: 'Image', webp: 'Image',
    svg: 'Image', bmp: 'Image', avif: 'Image',
    mp4: 'Video', webm: 'Video', mov: 'Video', avi: 'Video', mkv: 'Video',
    mp3: 'Audio', wav: 'Audio', flac: 'Audio', ogg: 'Audio', m4a: 'Audio',
    pdf: 'PDF', zip: 'Archive', rar: 'Archive', '7z': 'Archive', tar: 'Archive', gz: 'Archive',
    txt: 'Text', md: 'Text', json: 'Text', xml: 'Text', yaml: 'Text', yml: 'Text',
    doc: 'Document', docx: 'Document', xls: 'Spreadsheet', xlsx: 'Spreadsheet',
  };
  return types[ext] || 'File';
}

function isVideoFile(f) { return !!(f && f.mimeType && f.mimeType.indexOf('video/') === 0); }
function isImageFile(f) { return !!(f && f.mimeType && f.mimeType.indexOf('image/') === 0); }
function isMediaFile(f) { return isVideoFile(f) || isImageFile(f); }

const State = {
  path: '/',
  files: [],
  selected: new Set(),
  sort: 'date',
  order: 'asc',
  view: 'grid',
  searchQuery: '',
  searchResults: null,
  clipboard: null,
  ratings: {},
  serverVideoThumbs: true,

  init() {
    const view = localStorage.getItem('arborforge-view');
    if (view) this.view = view;
    const path = localStorage.getItem('arborforge-path');
    if (path) this.path = path;
  },
  saveView() { localStorage.setItem('arborforge-view', this.view); },
  savePath() { localStorage.setItem('arborforge-path', this.path); },
  clearSelection() { this.selected.clear(); },
  toggleSelect(name) {
    if (this.selected.has(name)) this.selected.delete(name);
    else this.selected.add(name);
  },
  selectRange(fromIdx, toIdx) {
    const names = this.currentFiles().map(f => f.name);
    const start = Math.min(fromIdx, toIdx);
    const end = Math.max(fromIdx, toIdx);
    for (let i = start; i <= end; i++) this.selected.add(names[i]);
  },
  selectAll() {
    this.currentFiles().forEach(f => this.selected.add(f.name));
  },
  currentFiles() {
    return this.searchResults || this.files;
  },
  selectedFiles() {
    return this.currentFiles().filter(f => this.selected.has(f.name));
  },
};

const Toast = {
  container: null,
  init() {
    this.container = document.createElement('div');
    this.container.className = 'toast-container';
    document.body.appendChild(this.container);
  },
  show(msg, type) {
    const el = document.createElement('div');
    el.className = `toast ${type || 'info'}`;
    el.textContent = msg;
    this.container.appendChild(el);
    setTimeout(() => { el.remove(); }, 3000);
  },
  success(m) { this.show(m, 'success'); },
  error(m) { this.show(m, 'error'); },
  info(m) { this.show(m, 'info'); },
};

const Dialogs = {
  rename(file, cb) {
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog-card">
        <h3>Rename</h3>
        <label>New name</label>
        <input type="text" id="rename-input" value="${escapeAttr(file.name)}">
        <div class="dialog-actions">
          <button class="btn" id="rename-cancel">Cancel</button>
          <button class="btn btn-primary" id="rename-confirm">Rename</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const input = overlay.querySelector('#rename-input');
    input.focus();
    input.setSelectionRange(0, file.name.lastIndexOf('.') > 0 ? file.name.lastIndexOf('.') : file.name.length);
    overlay.querySelector('#rename-cancel').onclick = () => overlay.remove();
    overlay.querySelector('#rename-confirm').onclick = async () => {
      const newName = input.value.trim();
      if (!newName) return;
      overlay.querySelector('#rename-confirm').disabled = true;
      const res = await API.rename(file.path, newName);
      overlay.remove();
      if (res.success) { Toast.success('Renamed'); refresh(); }
      else Toast.error(res.error);
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') overlay.querySelector('#rename-confirm').click();
      if (e.key === 'Escape') overlay.remove();
    };
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  },

  mkdir(path, cb) {
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog-card">
        <h3>New Folder</h3>
        <label>Folder name</label>
        <input type="text" id="mkdir-input" placeholder="untitled folder">
        <div class="dialog-actions">
          <button class="btn" id="mkdir-cancel">Cancel</button>
          <button class="btn btn-primary" id="mkdir-confirm">Create</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const input = overlay.querySelector('#mkdir-input');
    input.focus();
    overlay.querySelector('#mkdir-cancel').onclick = () => overlay.remove();
    overlay.querySelector('#mkdir-confirm').onclick = async () => {
      const name = input.value.trim() || 'untitled folder';
      overlay.querySelector('#mkdir-confirm').disabled = true;
      const res = await API.mkdir(path, name);
      overlay.remove();
      if (res.success) { Toast.success('Folder created'); refresh(); }
      else Toast.error(res.error);
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') overlay.querySelector('#mkdir-confirm').click();
      if (e.key === 'Escape') overlay.remove();
    };
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  },

  deleteConfirm(paths, cb) {
    const count = paths.length;
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog-card">
        <h3>Delete ${count} item${count > 1 ? 's' : ''}</h3>
        <p style="color:var(--text2);margin-bottom:8px">${escapeHtml(paths[0])}${count > 1 ? ` and ${count - 1} more` : ''}</p>
        <label><input type="checkbox" id="delete-permanent"> Delete permanently (skip trash)</label>
        <div class="dialog-actions">
          <button class="btn" id="delete-cancel">Cancel</button>
          <button class="btn btn-danger" id="delete-confirm">Delete</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#delete-cancel').onclick = () => overlay.remove();
    overlay.querySelector('#delete-confirm').onclick = async () => {
      const permanent = overlay.querySelector('#delete-permanent').checked;
      overlay.querySelector('#delete-confirm').disabled = true;
      const res = await API.delete(paths, permanent);
      overlay.remove();
      if (res.success) { Toast.success('Deleted'); State.selected.clear(); refresh(); }
      else Toast.error(res.error || 'Delete failed');
    };
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  },

  copyMove(paths, cb) {
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog-card">
        <h3>${State.clipboard?.action === 'move' ? 'Move' : 'Copy'} to...</h3>
        <label>Destination path</label>
        <input type="text" id="copymove-input" value="${escapeAttr(State.path)}">
        <p style="color:var(--text2);font-size:12px;margin-top:4px">Enter absolute path</p>
        <div class="dialog-actions">
          <button class="btn" id="copymove-cancel">Cancel</button>
          <button class="btn btn-primary" id="copymove-confirm">${State.clipboard?.action === 'move' ? 'Move' : 'Copy'}</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const input = overlay.querySelector('#copymove-input');
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    overlay.querySelector('#copymove-cancel').onclick = () => overlay.remove();
    overlay.querySelector('#copymove-confirm').onclick = async () => {
      const dest = input.value.trim();
      if (!dest) return;
      overlay.querySelector('#copymove-confirm').disabled = true;
      const res = await API.copy(paths, dest, State.clipboard?.action || 'copy');
      overlay.remove();
      State.clipboard = null;
      if (res.success) { Toast.success('Complete'); refresh(); }
      else Toast.error(res.error || 'Operation failed');
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') overlay.querySelector('#copymove-confirm').click();
      if (e.key === 'Escape') overlay.remove();
    };
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  },
};

function escapeHtml(str) {
  var div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

/* escapeHtml leaves quotes intact, so attribute values need their own escape. */
function escapeAttr(str) {
  return String(str === null || str === undefined ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parentDirOf(path) {
  var idx = String(path || '').lastIndexOf('/');
  return idx > 0 ? path.substring(0, idx) : '/';
}

function estimateFps(video, callback) {
  if (!video || !('requestVideoFrameCallback' in video)) { callback(null); return; }
  var times = [];
  function onFrame(now, md) {
    times.push(md.mediaTime);
    if (times.length >= 10) {
      var sum = 0;
      for (var i = 1; i < times.length; i++) sum += times[i] - times[i-1];
      var avg = sum / (times.length - 1);
      callback(avg > 0 ? Math.round(1 / avg) : null);
      return;
    }
    video.requestVideoFrameCallback(onFrame);
  }
  video.requestVideoFrameCallback(onFrame);
}

let currentPreviewIndex = -1;
let previewFiles = [];
let previewOverlay = null;
let previewKeyHandler = null;
let previewShuffleActive = false;
let previewShuffleRecent = [];
let fileSceneGroups = null;

function getCurrentPreviewFile() {
  return previewFiles[currentPreviewIndex] || null;
}

function previewMediaHtml(file) {
  if (isImageFile(file)) {
    return '<img src="' + escapeAttr(API.streamFor(file)) + '" alt="' + escapeAttr(file.name) + '" draggable="false">';
  }
  if (isVideoFile(file)) {
    return '<video src="' + escapeAttr(API.streamFor(file)) + '" controls autoplay preload="metadata"></video>';
  }
  return '<div style="padding:40px;text-align:center;color:var(--text2)">' +
    '<div style="font-size:64px;margin-bottom:16px">' + extIcon(file.name, file.isDir) + '</div>' +
    '<div>' + escapeHtml(file.name) + '</div>' +
    '<div style="font-size:12px;margin-top:8px">Preview not available for this file type</div>' +
  '</div>';
}

function previewHeaderHtml(file) {
  var buttons = [-10, -1, 1, 10].map(function(step) {
    return '<button class="btn btn-icon score-btn" data-score="' + step + '">' +
      (step > 0 ? '+' + step : step) + '</button>';
  }).join('');
  return escapeHtml(file.name) +
    '<span class="score-slot">' + renderScoreSlot(file.rating) + '</span>' +
    '<span class="score-adjust">' + buttons + '</span>' +
    '<span class="preview-stats" id="preview-stats"></span>';
}

function attachPreviewStats(video, file) {
  if (!video || !previewOverlay) return;
  var statsEl = previewOverlay.querySelector('#preview-stats');
  if (!statsEl) return;
  function fill() {
    if (!video.videoWidth) return;
    var sep = ' \u00B7 ';
    var txt = video.videoWidth + 'x' + video.videoHeight;
    if (video.duration > 0) txt += sep + Math.round(file.size * 8 / video.duration / 1000) + 'kbps';
    statsEl.textContent = txt;
    estimateFps(video, function(fps) {
      if (fps) statsEl.textContent = txt + sep + fps + 'fps';
    });
  }
  if (video.readyState >= 1) fill();
  else video.addEventListener('loadedmetadata', fill, { once: true });
}

function updatePreviewScore() {
  if (!previewOverlay) return;
  var file = getCurrentPreviewFile();
  var slot = previewOverlay.querySelector('.score-slot');
  if (file && slot) slot.innerHTML = renderScoreSlot(file.rating);
}

function previewVideoEl() {
  return previewOverlay ? previewOverlay.querySelector('video') : null;
}

function pausePreviewPlayback() {
  var video = previewVideoEl();
  if (!video) return false;
  var wasPlaying = !video.paused;
  video.pause();
  return wasPlaying;
}

function resumePreviewPlayback() {
  var video = previewVideoEl();
  if (video) video.play()['catch'](function() {});
}

/* Overlays stacked on top of the player own the keyboard while they are open. */
function suspendPreviewKeys() {
  if (previewKeyHandler) document.removeEventListener('keydown', previewKeyHandler);
}

function resumePreviewKeys() {
  if (!previewOverlay || !previewKeyHandler) return;
  document.removeEventListener('keydown', previewKeyHandler);
  document.addEventListener('keydown', previewKeyHandler);
}

/* Takes a path, not an object: the same file can reach us as a separate
   record from another listing (the compare picker, for instance). */
function removePreviewFile(file) {
  var idx = -1;
  for (var i = 0; i < previewFiles.length; i++) {
    if (previewFiles[i].path === file.path) { idx = i; break; }
  }
  if (idx >= 0) {
    previewFiles.splice(idx, 1);
    if (previewFiles.length === 0) { closePreview(); refresh(); return; }
    if (idx < currentPreviewIndex) currentPreviewIndex--;
    if (currentPreviewIndex >= previewFiles.length) currentPreviewIndex = previewFiles.length - 1;
    refreshPreviewContent();
  }
  refresh();
}

function startPlayerCompare() {
  var file = getCurrentPreviewFile();
  if (!file) return;
  if (!isMediaFile(file)) { Toast.info('Compare works with images and videos'); return; }

  var wasPlaying = pausePreviewPlayback();
  suspendPreviewKeys();

  FilePicker.open({
    title: 'Compare "' + file.name + '" with...',
    startPath: parentDirOf(file.path),
    excludePath: file.path,
    onCancel: function() {
      resumePreviewKeys();
      if (wasPlaying) resumePreviewPlayback();
    },
    onPick: function(other) {
      CompareView.open({
        left: file,
        right: other,
        onDelete: function(deleted) {
          removePreviewFile(deleted);
          pausePreviewPlayback();
          wasPlaying = false;
        },
        onClose: function(info) {
          resumePreviewKeys();
          if (info && info.ratingsChanged) { updatePreviewScore(); refresh(); }
          if (wasPlaying) resumePreviewPlayback();
        },
      });
    },
  });
}

function setupVideoElement(video) {
  if (!video || video.tagName !== 'VIDEO') return;
  video.loop = !previewShuffleActive;
  if (previewShuffleActive) {
    video.removeEventListener('ended', onShuffleEnded);
    video.addEventListener('ended', onShuffleEnded);
  } else {
    video.removeEventListener('ended', onShuffleEnded);
  }
}

function onShuffleEnded() {
  if (!previewShuffleActive || previewFiles.length < 2) return;
  const videoIndices = previewFiles
    .map(function(f, i) { return f.mimeType && f.mimeType.startsWith('video/') ? i : -1; })
    .filter(function(i) { return i >= 0; });
  if (videoIndices.length < 2) { previewShuffleActive = false; return; }

  var currentFile = previewFiles[currentPreviewIndex];
  var currentGroup = currentFile && fileSceneGroups ? fileSceneGroups[currentFile.path] : undefined;
  var sameGroupIdx = {};

  if (currentGroup !== undefined) {
    videoIndices.forEach(function(i) {
      var f = previewFiles[i];
      if (f && fileSceneGroups[f.path] === currentGroup) sameGroupIdx[i] = true;
    });
  }

  // Preference tiers: (1) different-group not recent, (2) different-group OK,
  // (3) same-group not recent, (4) all videos
  var tiers = [];

  if (currentGroup !== undefined) {
    // Tier 1: different group, not in recent
    tiers.push(videoIndices.filter(function(i) { return !sameGroupIdx[i] && previewShuffleRecent.indexOf(i) < 0; }));
    // Tier 2: different group (allow recent repeats)
    tiers.push(videoIndices.filter(function(i) { return !sameGroupIdx[i]; }));
  }

  // Tier 3: not in recent (any group)
  tiers.push(videoIndices.filter(function(i) { return previewShuffleRecent.indexOf(i) < 0; }));
  // Tier 4: all videos
  tiers.push(videoIndices);

  var pick = null;
  for (var t = 0; t < tiers.length; t++) {
    if (tiers[t].length > 0) {
      pick = tiers[t][Math.floor(Math.random() * tiers[t].length)];
      break;
    }
  }

  if (pick === null) { previewShuffleRecent.length = 0; pick = videoIndices[Math.floor(Math.random() * videoIndices.length)]; }

  previewShuffleRecent.push(pick);
  var maxRecent = Math.max(3, Math.floor(videoIndices.length / 2));
  if (previewShuffleRecent.length > maxRecent) previewShuffleRecent.shift();
  currentPreviewIndex = pick;
  refreshPreviewContent();
}

function refreshPreviewContent() {
  var file = getCurrentPreviewFile();
  if (!file) { closePreview(); return; }

  var header = previewOverlay.querySelector('.modal-info .filename');
  var details = previewOverlay.querySelector('.modal-info .details');
  var contentArea = previewOverlay.querySelector('.preview-content');
  var shuffleBtn = previewOverlay.querySelector('#preview-shuffle');

  details.textContent = formatSize(file.size) + ' \u00B7 ' + (file.mimeType || 'Unknown');
  if (shuffleBtn) shuffleBtn.classList.toggle('active', previewShuffleActive);

  contentArea.innerHTML = previewMediaHtml(file);
  header.innerHTML = previewHeaderHtml(file);

  var video = contentArea.querySelector('video');
  setupVideoElement(video);
  attachPreviewStats(video, file);

  var prevBtn = previewOverlay.querySelector('#preview-prev');
  var nextBtn = previewOverlay.querySelector('#preview-next');
  if (prevBtn) prevBtn.style.display = currentPreviewIndex > 0 ? '' : 'none';
  if (nextBtn) nextBtn.style.display = currentPreviewIndex < previewFiles.length - 1 ? '' : 'none';
}

function closePreview() {
  previewShuffleActive = false;
  previewShuffleRecent.length = 0;
  if (previewOverlay) {
    document.removeEventListener('keydown', previewKeyHandler);
    previewOverlay.remove();
    previewOverlay = null;
  }
}


var MASS_PAGE_SIZE = 9;

function openMassPreview() {
  closePreview();
  var mediaFiles = State.files.filter(function(f) {
    if (f.isDir) return false;
    var m = f.mimeType || '';
    return m.startsWith('image/') || m.startsWith('video/');
  });
  if (mediaFiles.length === 0) { Toast.info('No media files in this folder'); return; }

  var checked = {};
  var checkedCount = 0;
  var lastClickedIdx = -1;
  var currentPage = 0;
  var totalPages = Math.ceil(mediaFiles.length / MASS_PAGE_SIZE);
  var gridCols = 3;

  var overlay = document.createElement('div');
  overlay.className = 'mass-preview-overlay';
  var grid = document.createElement('div');
  grid.className = 'mass-preview-grid';

  function pageStart() { return currentPage * MASS_PAGE_SIZE; }
  function pageEnd() { return Math.min(pageStart() + MASS_PAGE_SIZE, mediaFiles.length); }
  function pageFiles() { return mediaFiles.slice(pageStart(), pageEnd()); }

  function layoutGrid(files) {
    if (files.length === 0) return;
    var headerH = overlay.querySelector('.mass-preview-header') ? overlay.querySelector('.mass-preview-header').offsetHeight : 44;
    var barH = overlay.querySelector('.mass-preview-bar') ? overlay.querySelector('.mass-preview-bar').offsetHeight : 44;
    var gap = 4;
    var pad = 6;
    var availW = window.innerWidth - pad * 2;
    var availH = window.innerHeight - headerH - barH - pad * 2;
    var numRows = Math.ceil(files.length / gridCols);
    var rowGapTotal = (numRows - 1) * gap;
    var colGapTotal = (gridCols - 1) * gap;
    var cellH = Math.floor((availH - rowGapTotal) / numRows);
    var cellW = Math.floor((availW - colGapTotal) / gridCols);
    grid.style.gridTemplateColumns = 'repeat(' + gridCols + ', ' + cellW + 'px)';
    grid.style.gridAutoRows = cellH + 'px';
  }

  function render() {
    var files = pageFiles();
    var offset = pageStart();
    grid.innerHTML = '';

    for (var i = 0; i < files.length; i++) {
      var fi = files[i];
      var globalIdx = offset + i;
      var isVideo = fi.mimeType && fi.mimeType.startsWith('video/');
      var isChecked = checked[globalIdx] ? ' checked' : '';
      var thumbSrc = API.thumbFor(fi, 320);

      var item = document.createElement('div');
      item.className = 'mass-preview-item' + isChecked;
      item.dataset.idx = globalIdx;
      item.innerHTML =
        '<div class="check-wrap"><input type="checkbox"' + (isChecked ? ' checked' : '') + '></div>' +
        (isVideo
          ? '<video class="preview-media" src="' + escapeAttr(API.streamFor(fi)) + '" muted loop preload="metadata" playsinline></video>'
          : '<img class="preview-media" src="' + escapeAttr(thumbSrc) + '" alt="' + escapeAttr(fi.name) + '" loading="lazy">'
        ) +
        '<div class="file-label">' + escapeHtml(fi.name) + '</div>';
      grid.appendChild(item);
    }

    var showPrev = currentPage > 0;
    var showNext = currentPage < totalPages - 1;

    overlay.innerHTML =
      '<div class="mass-preview-header">' +
        '<button class="btn" id="mass-preview-close">&times;</button>' +
        '<h2>Media Preview</h2>' +
        '<span class="count">' + mediaFiles.length + ' file' + (mediaFiles.length !== 1 ? 's' : '') + '</span>' +
        '<div class="spacer"></div>' +
        '<button class="btn" id="mass-prev-page"' + (showPrev ? '' : ' disabled') + '>Prev</button>' +
        '<span class="mass-page-label" style="font-size:12px;color:var(--text3)">' + (currentPage + 1) + '/' + totalPages + '</span>' +
        '<button class="btn" id="mass-next-page"' + (showNext ? '' : ' disabled') + '>Next</button>' +
        '<button class="btn" id="mass-select-all">Select All</button>' +
        '<button class="btn" id="mass-deselect-all">Clear</button>' +
      '</div>';
    overlay.appendChild(grid);
    var bar = document.createElement('div');
    bar.className = 'mass-preview-bar';
    bar.innerHTML =
      '<span class="selected-count" id="mass-selected-count">' + checkedCount + ' selected</span>' +
      '<div class="spacer"></div>' +
      '<button class="btn btn-danger" id="mass-delete-btn"' + (checkedCount === 0 ? ' disabled' : '') + '>' +
        'Delete Selected (' + checkedCount + ')' +
      '</button>';
    overlay.appendChild(bar);
    document.body.appendChild(overlay);

    layoutGrid(files);

    overlay.querySelector('#mass-preview-close').onclick = function() { overlay.remove(); };
    overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };
    overlay.querySelector('#mass-prev-page').onclick = function() {
      if (currentPage > 0) { currentPage--; overlay.remove(); render(); }
    };
    overlay.querySelector('#mass-next-page').onclick = function() {
      if (currentPage < totalPages - 1) { currentPage++; overlay.remove(); render(); }
    };
    overlay.querySelector('#mass-select-all').onclick = function() {
      for (var i = 0; i < mediaFiles.length; i++) { checked[i] = true; }
      checkedCount = mediaFiles.length;
      overlay.remove(); render();
    };
    overlay.querySelector('#mass-deselect-all').onclick = function() {
      checked = {}; checkedCount = 0;
      overlay.remove(); render();
    };

    var deleteBtn = overlay.querySelector('#mass-delete-btn');
    deleteBtn.onclick = async function() {
      var indices = [];
      for (var k in checked) { if (checked[k]) indices.push(parseInt(k)); }
      indices.sort(function(a, b) { return b - a; });
      var paths = indices.map(function(i) { return mediaFiles[i].path; });
      if (!confirm('Delete ' + paths.length + ' file' + (paths.length !== 1 ? 's' : '') + '?')) return;
      deleteBtn.disabled = true; deleteBtn.textContent = 'Deleting...';
      var res = await API.delete(paths, false);
      if (res.success) {
        for (var ii = 0; ii < indices.length; ii++) mediaFiles.splice(indices[ii], 1);
        checked = {}; checkedCount = 0;
        totalPages = Math.ceil(mediaFiles.length / MASS_PAGE_SIZE);
        if (currentPage >= totalPages) currentPage = Math.max(0, totalPages - 1);
        Toast.success('Deleted ' + paths.length + ' file' + (paths.length !== 1 ? 's' : ''));
        if (mediaFiles.length === 0) { overlay.remove(); refresh(); return; }
        overlay.remove(); render(); refresh();
      } else {
        deleteBtn.disabled = false;
        deleteBtn.textContent = 'Delete Selected (' + checkedCount + ')';
        Toast.error(res.error || 'Delete failed');
      }
    };

    var countEl = overlay.querySelector('#mass-selected-count');
    grid.querySelectorAll('.mass-preview-item').forEach(function(el) {
      var idx = parseInt(el.dataset.idx);
      var cb = el.querySelector('input[type=checkbox]');
      var media = el.querySelector('.preview-media');

      if (media && media.tagName === 'VIDEO') {
        media.play()['catch'](function() {});
        el.addEventListener('mouseenter', function() { media.muted = false; });
        el.addEventListener('mouseleave', function() { media.muted = true; });
      }

      el.addEventListener('click', function(e) {
        if (e.target.tagName === 'INPUT') return;
        if (e.shiftKey && lastClickedIdx >= 0) {
          var start = Math.min(lastClickedIdx, idx);
          var end = Math.max(lastClickedIdx, idx);
          var isAnchorChecked = !!checked[lastClickedIdx];
          for (var j = start; j <= end; j++) {
            if (isAnchorChecked) { checked[j] = true; } else { delete checked[j]; }
          }
        } else {
          if (checked[idx]) { delete checked[idx]; } else { checked[idx] = true; }
        }
        lastClickedIdx = idx;
        checkedCount = 0;
        grid.querySelectorAll('.mass-preview-item').forEach(function(item) {
          var i = parseInt(item.dataset.idx);
          var c = item.querySelector('input[type=checkbox]');
          var isCh = !!checked[i];
          if (isCh) checkedCount++;
          item.classList.toggle('checked', isCh); c.checked = isCh;
        });
        countEl.textContent = checkedCount + ' selected';
        deleteBtn.disabled = checkedCount === 0;
        deleteBtn.textContent = 'Delete Selected (' + checkedCount + ')';
      });

      cb.addEventListener('change', function() {
        if (cb.checked) { checked[idx] = true; } else { delete checked[idx]; }
        checkedCount = 0;
        for (var k in checked) { if (checked[k]) checkedCount++; }
        el.classList.toggle('checked', cb.checked);
        countEl.textContent = checkedCount + ' selected';
        deleteBtn.disabled = checkedCount === 0;
        deleteBtn.textContent = 'Delete Selected (' + checkedCount + ')';
      });
    });
  }

  render();
}

function openPreview(files, index) {
  previewFiles = files || [];
  currentPreviewIndex = index;
  var file = getCurrentPreviewFile();
  if (!file) return;

  closePreview();

  var overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'preview-overlay';
  previewOverlay = overlay;

  overlay.innerHTML =
    '<div style="position:relative">' +
      '<button class="modal-close" id="preview-close">&times;</button>' +
      (files.length > 1 ? '<button class="modal-nav prev" id="preview-prev">&#8249;</button>' : '') +
      '<div class="preview-content">' + previewMediaHtml(file) + '</div>' +
      (files.length > 1 ? '<button class="modal-nav next" id="preview-next">&#8250;</button>' : '') +
      '<div class="modal-info">' +
        '<div class="info-left">' +
          '<div class="filename" id="preview-filename">' + previewHeaderHtml(file) + '</div>' +
          '<div class="details" id="preview-details">' + formatSize(file.size) + ' \u00B7 ' + (file.mimeType || 'Unknown') + '</div>' +
        '</div>' +
        '<div class="actions">' +
          '<button class="btn" id="preview-download">Download</button>' +
          '<button class="btn" id="preview-delete">Delete</button>' +
          '<button class="btn" id="preview-info-btn">Info</button>' +
          '<button class="btn" id="preview-shuffle" title="Play random videos from this folder">Shuffle</button>' +
          '<button class="btn" id="preview-compare" title="Compare with another file (C)">Compare</button>' +
        '</div>' +
      '</div>' +
    '</div>';

  document.body.appendChild(overlay);

  var video = overlay.querySelector('video');
  setupVideoElement(video);
  attachPreviewStats(video, file);

  function navTo(newIndex) {
    currentPreviewIndex = newIndex;
    refreshPreviewContent();
  }

  overlay.querySelector('#preview-close').onclick = closePreview;
  overlay.querySelector('#preview-download').onclick = function() {
    var f = getCurrentPreviewFile();
    if (!f) return;
    var a = document.createElement('a');
    a.href = API.downloadUrl(f.path);
    a.download = f.name;
    a.click();
  };
  overlay.querySelector('#preview-delete').onclick = async function() {
    var f = getCurrentPreviewFile();
    if (!f || !confirm('Delete "' + f.name + '"?')) return;
    var res = await API.delete([f.path], false);
    if (res.success) removePreviewFile(f);
    else Toast.error(res.error || 'Delete failed');
  };
  overlay.querySelector('#preview-info-btn').addEventListener('click', async function() {
    var f = getCurrentPreviewFile();
    if (!f) return;
    var info = await API.info(f.path);
    if (info.success) {
      var d = info.data.file;
      alert([
        'Name: ' + d.name,
        'Size: ' + formatSize(d.size),
        'Modified: ' + formatDate(d.modTime),
        'Type: ' + (d.mimeType || 'Folder'),
        'Mode: ' + d.mode,
      ].join('\n'));
    }
  });
  overlay.querySelector('#preview-shuffle').onclick = function() {
    previewShuffleActive = !previewShuffleActive;
    previewShuffleRecent.length = 0;
    refreshPreviewContent();
  };
  overlay.querySelector('#preview-compare').onclick = function() { startPlayerCompare(); };

  overlay.addEventListener('click', function(e) {
    var btn = e.target.closest('.score-btn');
    if (!btn) return;
    var f = getCurrentPreviewFile();
    if (!f) return;
    setFileRating(f, (f.rating || 0) + parseInt(btn.dataset.score, 10));
    updatePreviewScore();
  });

  var prevBtn = overlay.querySelector('#preview-prev');
  var nextBtn = overlay.querySelector('#preview-next');
  if (prevBtn) prevBtn.onclick = function() { if (currentPreviewIndex > 0) navTo(currentPreviewIndex - 1); };
  if (nextBtn) nextBtn.onclick = function() { if (currentPreviewIndex < previewFiles.length - 1) navTo(currentPreviewIndex + 1); };

  overlay.onclick = function(e) {
    if (e.target === overlay) closePreview();
  };

  previewKeyHandler = function(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') { closePreview(); }
    if (e.key === 'ArrowLeft' && currentPreviewIndex > 0) { navTo(currentPreviewIndex - 1); }
    if (e.key === 'ArrowRight' && currentPreviewIndex < previewFiles.length - 1) { navTo(currentPreviewIndex + 1); }
    if (e.key === 'c' || e.key === 'C') { startPlayerCompare(); }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      var f = getCurrentPreviewFile();
      if (f && !f.isDir) {
        var btn = overlay.querySelector('#preview-delete');
        if (btn) btn.click();
      }
    }
  };
  document.addEventListener('keydown', previewKeyHandler);
}

function openSideBySide() {
  var mediaFiles = State.files.filter(function(f) {
    var m = f.mimeType || '';
    return m.startsWith('video/') || m.startsWith('image/');
  });
  if (mediaFiles.length < 2) { Toast.info('Need at least 2 media files'); return; }

  var overlay = document.createElement('div');
  overlay.className = 'compare-overlay';

  var sceneGroups = [];
  var currentSceneIdx = 0;
  var currentCompIdx = 0;
  var sceneRatings = {};
  var sceneCompleted = {};

  function getBlockHash(file) {
    return new Promise(function(resolve) {
      var isVideo = file.mimeType && file.mimeType.startsWith('video/');
      var timeout = setTimeout(function() { resolve(null); }, 6000);

      function processImage(source, w, h) {
        var nw = w || 1, nh = h || 1;
        var ar = nw / nh;
        var LONG = 120;
        var W = ar >= 1 ? LONG : Math.round(LONG * ar);
        var H = ar >= 1 ? Math.round(LONG / ar) : LONG;
        W = Math.max(W, 40); H = Math.max(H, 40);
        var c = document.createElement('canvas');
        c.width = W; c.height = H;
        c.getContext('2d').drawImage(source, 0, 0, W, H);
        var data = c.getContext('2d').getImageData(0, 0, W, H).data;
        var bs = 8;
        var cols = Math.max(5, Math.floor(W / bs));
        var rows = Math.max(5, Math.floor(H / bs));
        var bw = Math.floor(W / cols), bh = Math.floor(H / rows);
        var blocks = [ar];
        for (var by = 0; by < rows; by++) {
          for (var bx = 0; bx < cols; bx++) {
            var sum = 0, count = 0;
            for (var py = 0; py < bh; py++) {
              for (var px = 0; px < bw; px++) {
                var idx = ((by * bh + py) * W + (bx * bw + px)) * 4;
                sum += data[idx] * 0.299 + data[idx+1] * 0.587 + data[idx+2] * 0.114;
                count++;
              }
            }
            blocks.push(sum / count);
          }
        }
        clearTimeout(timeout);
        resolve(blocks);
      }

      if (isVideo) {
        var video = document.createElement('video');
        video.muted = true; video.playsInline = true; video.preload = 'auto';
        video.src = API.streamFor(file);
        video.play()['catch'](function() {});
        function capture() {
          if (!video.videoWidth || !video.videoHeight) { video.addEventListener('canplay', capture, { once: true }); return; }
          processImage(video, video.videoWidth, video.videoHeight);
          video.pause(); video.remove();
        }
        video.addEventListener('canplay', capture, { once: true });
        video.onerror = function() { clearTimeout(timeout); resolve(null); };
      } else {
        var img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = function() { processImage(img, img.naturalWidth, img.naturalHeight); };
        img.onerror = function() { clearTimeout(timeout); resolve(null); };
        img.src = API.thumbFor(file, 256);
      }
    });
  }

  function compareBlocks(a, b) {
    if (!a || !b) return 0;
    if (a.length < 2 || b.length < 2) return 0;
    if (Math.abs(a[0] - b[0]) > 0.02) return 0;
    if (a.length !== b.length) return 0;
    var matched = 0;
    for (var i = 1; i < a.length; i++) {
      if (Math.abs(a[i] - b[i]) < 20) matched++;
    }
    return matched / (a.length - 1);
  }

  async function groupByScene(fileList) {
    var data = await parallelMap(fileList, function(f) { return getBlockHash(f); }, 4);
    var groups = [], assigned = {};
    for (var i = 0; i < fileList.length; i++) {
      if (assigned[i]) continue;
      var group = [fileList[i]]; assigned[i] = true;
      for (var j = i + 1; j < fileList.length; j++) {
        if (assigned[j]) continue;
        if (!data[i] || !data[j]) continue;
        var sim = compareBlocks(data[i], data[j]);
        if (sim > 0.95) { group.push(fileList[j]); assigned[j] = true; }
      }
      groups.push(group);
    }
    return groups;
  }

  async function parallelMap(items, fn, concurrency) {
    var results = new Array(items.length);
    var idx = 0;
    function next() {
      if (idx >= items.length) return;
      var i = idx++;
      return fn(items[i]).then(function(r) { results[i] = r; return next(); });
    }
    var workers = [];
    for (var w = 0; w < concurrency; w++) workers.push(next());
    await Promise.all(workers);
    return results;
  }

  function assignRatings(groupIdx) {
    var group = sceneGroups[groupIdx];
    if (!group || group.length === 0) return {};
    var wins = sceneRatings[groupIdx] || {};
    var maxWins = group.length - 1;
    var ratings = {};
    for (var i = 0; i < group.length; i++) {
      var f = group[i];
      var w = wins[f.path] || 0;
      ratings[f.path] = maxWins > 0 ? Math.max(1, Math.round(w / maxWins * 100)) : 50;
    }
    return ratings;
  }

  function showSceneList() {
    overlay.innerHTML =
      '<div class="compare-header">' +
        '<button class="btn" id="compare-close">&times;</button>' +
        '<h2>Side-by-Side Compare</h2>' +
        '<span class="progress">' + mediaFiles.length + ' files in ' + sceneGroups.length + ' groups</span>' +
        '<div class="spacer"></div>' +
        '<button class="btn" id="compare-skip-all">Skip Scene</button>' +
      '</div>' +
      '<div class="compare-scene-list">' +
        '<h3>Select a scene to compare</h3>' +
        sceneGroups.map(function(g, gi) {
          var thumbs = g.slice(0, 5).map(function(f) {
            return '<img src="' + escapeAttr(API.thumbFor(f, 64)) + '" alt="" loading="lazy">';
          }).join('');
          var done = sceneCompleted[gi];
          return '<button class="compare-scene-btn" data-gi="' + gi + '">' +
            '<div class="scene-thumbs">' + thumbs + (g.length > 5 ? '<span style="font-size:18px;line-height:24px">+</span>' : '') + '</div>' +
            '<span style="flex:1;text-align:left">Group ' + (gi + 1) + ' (' + g.length + ' files)' + (done ? ' \u2713' : '') + '</span>' +
            '<span style="font-size:12px;color:var(--text3)">' + (done ? 'Done' : 'Compare') + '</span>' +
          '</button>';
        }).join('') +
        (sceneGroups.length === 0 ? '<p style="color:var(--text3)">No video groups found</p>' : '') +
        '<div style="margin-top:16px">' +
          '<button class="btn" id="compare-finish-all" ' + (Object.keys(sceneRatings).length === 0 ? 'disabled' : '') + '>Save Ratings & Close</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(overlay);
    overlay.querySelector('#compare-close').onclick = function() { overlay.remove(); };
    overlay.querySelector('#compare-skip-all').onclick = function() {
      currentSceneIdx++;
      if (currentSceneIdx >= sceneGroups.length) { overlay.remove(); return; }
      showSceneList();
    };
    overlay.querySelector('#compare-finish-all').onclick = async function() {
      overlay.querySelector('#compare-finish-all').disabled = true;
      overlay.querySelector('#compare-finish-all').textContent = 'Saving...';
      await saveAllRatings();
      overlay.remove();
      refresh();
      Toast.success('Ratings saved');
    };
    overlay.querySelectorAll('.compare-scene-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        currentSceneIdx = parseInt(btn.dataset.gi);
        currentCompIdx = 0;
        startComparisons();
      });
    });
  }

  async function saveAllRatings() {
    var all = {};
    for (var gi in sceneRatings) {
      var ratings = assignRatings(parseInt(gi));
      for (var path in ratings) all[path] = ratings[path];
    }
    var errors = [];
    for (var path in all) {
      try {
        var res = await API.request('POST', '/api/ratings', { path: path, rating: all[path] });
        if (!res.success) errors.push(path);
      } catch (e) { errors.push(path); }
    }
    if (errors.length > 0) Toast.error('Failed to save ' + errors.length + ' ratings');
  }

  var compareKeyHandler = null;

  function removeCompareKeys() {
    if (compareKeyHandler) {
      document.removeEventListener('keydown', compareKeyHandler);
      compareKeyHandler = null;
    }
  }

  function startComparisons() {
    var group = sceneGroups[currentSceneIdx];
    if (!group || group.length < 2) { Toast.info('Need at least 2 files'); return; }

    // Build all unique pairs: (0,1), (0,2), ..., (1,2), (1,3), ...
    var pairs = [];
    for (var ai = 0; ai < group.length; ai++) {
      for (var aj = ai + 1; aj < group.length; aj++) {
        pairs.push([ai, aj]);
      }
    }
    currentCompIdx = 0;
    var wins = {};
    group.forEach(function(f) { wins[f.path] = 0; });
    sceneRatings[currentSceneIdx] = wins;

    function renderCompare() {
      if (currentCompIdx >= pairs.length) {
        sceneCompleted[currentSceneIdx] = true;
        removeCompareKeys();
        showSceneList();
        return;
      }
      var pair = pairs[currentCompIdx];
      var leftFile = group[pair[0]];
      var rightFile = group[pair[1]];

      function mediaTag(id, file) {
        var isV = file.mimeType && file.mimeType.startsWith('video/');
        var src = isV ? API.streamFor(file) : API.thumbFor(file, 512);
        return isV
          ? '<video id="' + id + '" src="' + src + '" controls autoplay loop preload="metadata" playsinline></video>'
          : '<img id="' + id + '" src="' + src + '" draggable="false">';
      }

      function setupCompareStats(mediaId, nameId, file) {
        var el = overlay.querySelector('#' + mediaId);
        var nameEl = overlay.querySelector('#' + nameId);
        if (!el || !nameEl) return;
        var isVideo = file.mimeType && file.mimeType.startsWith('video/');
        var sep = ' \u00B7 ';
        var info = formatSize(file.size);
        if (isVideo && el.videoWidth) {
          info += sep + el.videoWidth + 'x' + el.videoHeight;
          if (el.duration > 0) info += sep + Math.round(file.size * 8 / el.duration / 1000) + 'kbps';
        }
        nameEl.innerHTML = escapeHtml(file.name) + '<span class="compare-stats">' + info + '</span>';
        if (isVideo) {
          estimateFps(el, function(fps) {
            if (fps) nameEl.innerHTML = escapeHtml(file.name) + '<span class="compare-stats">' + info + sep + fps + 'fps</span>';
          });
        }
      }

      removeCompareKeys();
      var lIsV = leftFile.mimeType && leftFile.mimeType.startsWith('video/');
      var rIsV = rightFile.mimeType && rightFile.mimeType.startsWith('video/');
      overlay.innerHTML =
        '<div class="compare-header">' +
          '<button class="btn" id="compare-close">&times;</button>' +
          '<h2>Group ' + (currentSceneIdx + 1) + '</h2>' +
          '<span class="progress">Match ' + (currentCompIdx + 1) + ' of ' + pairs.length + '</span>' +
          '<div class="spacer"></div>' +
          '<button class="btn" id="compare-skip">Skip</button>' +
        '</div>' +
        '<div class="compare-body">' +
          '<div class="compare-side">' +
            mediaTag('compare-media-l', leftFile) +
            '<div class="compare-label">Left</div>' +
            '<div class="compare-name" id="compare-name-l">' + escapeHtml(leftFile.name) + '</div>' +
          '</div>' +
          '<div class="compare-vs">VS</div>' +
          '<div class="compare-side">' +
            mediaTag('compare-media-r', rightFile) +
            '<div class="compare-label">Right</div>' +
            '<div class="compare-name" id="compare-name-r">' + escapeHtml(rightFile.name) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="compare-footer">' +
          '<button class="btn btn-primary" id="compare-pick-left">&larr; Left is Better</button>' +
          '<button class="btn" id="compare-pick-right">Right is Better &rarr;</button>' +
        '</div>';

      document.body.appendChild(overlay);
      setupCompareStats('compare-media-l', 'compare-name-l', leftFile);
      setupCompareStats('compare-media-r', 'compare-name-r', rightFile);

      // Sync videos if both are video
      var vL = overlay.querySelector('#compare-media-l');
      var vR = overlay.querySelector('#compare-media-r');
      if (lIsV && rIsV && vL && vR) {
        var syncing = false;
        function syncFrom(src, dst) {
          if (syncing || !src || !dst) return;
          syncing = true;
          if (Math.abs(src.currentTime - dst.currentTime) > 0.3) dst.currentTime = src.currentTime;
          if (src.paused !== dst.paused) { if (src.paused) dst.pause(); else dst.play()['catch'](function() {}); }
          syncing = false;
        }
        vL.addEventListener('seeked', function() { syncFrom(vL, vR); });
        vR.addEventListener('seeked', function() { syncFrom(vR, vL); });
        vL.addEventListener('play', function() { if (!vR.paused) return; syncing = true; vR.play()['catch'](function() {}); syncing = false; });
        vR.addEventListener('play', function() { if (!vL.paused) return; syncing = true; vL.play()['catch'](function() {}); syncing = false; });
        vL.addEventListener('pause', function() { if (vR.paused) return; syncing = true; vR.pause(); syncing = false; });
        vR.addEventListener('pause', function() { if (vL.paused) return; syncing = true; vL.pause(); syncing = false; });
      }

      var pickInProgress = false;

      function pickWinner(winnerIsLeft) {
        if (pickInProgress) return;
        pickInProgress = true;
        var winner = winnerIsLeft ? leftFile : rightFile;
        wins[winner.path] = (wins[winner.path] || 0) + 1;
        currentCompIdx++;
        renderCompare();
      }

      overlay.querySelector('#compare-close').onclick = function() { removeCompareKeys(); overlay.remove(); };
      overlay.querySelector('#compare-skip').onclick = function() {
        currentCompIdx++;
        renderCompare();
      };
      overlay.querySelector('#compare-pick-left').onclick = function() { pickWinner(true); };
      overlay.querySelector('#compare-pick-right').onclick = function() { pickWinner(false); };

      compareKeyHandler = function(e) {
        if (e.key === 'Escape') { removeCompareKeys(); overlay.remove(); }
        if (e.key === 'ArrowLeft') pickWinner(true);
        if (e.key === 'ArrowRight') pickWinner(false);
        if (e.key === 's' || e.key === 'S') { var sb = overlay.querySelector('#compare-skip'); if (sb) sb.click(); }
      };
      document.addEventListener('keydown', compareKeyHandler);
    }

    renderCompare();
  }

  // Initialize
  overlay.innerHTML = '<div class="compare-header"><h2>Side-by-Side Compare</h2><span class="progress">Grouping videos by scene...</span></div><div class="compare-body" style="justify-content:center;color:var(--text3);font-size:16px">Analyzing first frames...</div>';
  document.body.appendChild(overlay);

  groupByScene(mediaFiles).then(function(groups) {
    sceneGroups = groups;
    fileSceneGroups = {};
    groups.forEach(function(g, gi) {
      g.forEach(function(f) { fileSceneGroups[f.path] = gi; });
    });
    overlay.remove();
    showSceneList();
  });
}

/* ==================== RENDERING ==================== */

function renderLogin() {
  const app = document.getElementById('app');
  app.innerHTML = `
    <div class="login-screen">
      <div class="login-card">
        <div class="logo">&#x1F333;</div>
        <h1>ArborForge</h1>
        <p>File Manager</p>
        <label for="password">Password</label>
        <input type="password" id="password" autofocus autocomplete="current-password">
        <div class="error" id="login-error"></div>
        <button id="login-btn" class="btn btn-primary">Sign In</button>
        <div class="hint">Set ARBORFORGE_PASSWORD to configure</div>
      </div>
    </div>`;

  const input = document.getElementById('password');
  const btn = document.getElementById('login-btn');
  const err = document.getElementById('login-error');

  const doLogin = async () => {
    btn.disabled = true;
    err.textContent = '';
    const res = await API.login(input.value);
    if (res.success) {
      Toast.success('Welcome');
      initApp();
    } else {
      err.textContent = 'Invalid password';
      btn.disabled = false;
      input.focus();
    }
  };

  btn.onclick = doLogin;
  input.onkeydown = (e) => { if (e.key === 'Enter') doLogin(); };
  input.focus();
}

/* Identity of what the list is showing. While it stays the same, a re-render
   keeps the reader where they were; when it changes they are looking at
   different content, so the list starts at the top. */
function listContentKey() {
  return [State.path, State.searchQuery, State.sort, State.order, State.view].join('\u0000');
}

let renderedListKey = null;
let gridThumbQueue = null;

function restoreListScroll(container, previousTop, sameContent) {
  if (!sameContent) { container.scrollTop = 0; return; }
  var maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
  container.scrollTop = Math.min(previousTop, maxTop);
}

/* Selection is a class flip, so clicking a file in a folder of thousands does
   not rebuild the whole list (and cannot lose the scroll position). */
function updateSelectionClasses() {
  const files = State.currentFiles();
  const container = document.getElementById('file-container');
  if (container) {
    container.querySelectorAll('[data-idx]').forEach(function(el) {
      var f = files[parseInt(el.dataset.idx, 10)];
      el.classList.toggle('selected', !!(f && State.selected.has(f.name)));
    });
  }
  renderSelectionBar();
}

function renderFileList() {
  const files = State.currentFiles();
  const container = document.getElementById('file-container');
  const view = State.view;
  const previousTop = container.scrollTop;
  const sameContent = listContentKey() === renderedListKey;
  renderedListKey = listContentKey();

  if (gridThumbQueue) { gridThumbQueue.stop(); gridThumbQueue = null; }

  if (!files || files.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="icon">${State.searchQuery ? '\uD83D\uDD0D' : '\uD83D\uDCC2'}</div>
        <h3>${State.searchQuery ? 'No results found' : 'Empty folder'}</h3>
        <p>${State.searchQuery ? `No files match "${escapeHtml(State.searchQuery)}"` : 'This folder has no files'}</p>
      </div>`;
    renderSelectionBar();
    return;
  }

  if (view === 'grid') {
    let html = '<div class="file-grid">';
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const sel = State.selected.has(f.name) ? ' selected' : '';
      const isVideo = isVideoFile(f);
      const isImage = isImageFile(f);

      let thumbHtml;
      if (f.isDir) {
        thumbHtml = `<div class="thumb"><div class="icon-placeholder">&#x1F4C1;</div></div>`;
      } else if (isImage || isVideo) {
        /* Videos fall back to a frame captured here only when the server
           cannot render them. */
        const captured = isVideo ? ThumbCache.get(f) : null;
        const needsCapture = isVideo && !captured && !State.serverVideoThumbs;
        const thumbSrc = captured || API.thumbFor(f, 256);
        thumbHtml = `<div class="thumb"><img src="${escapeAttr(thumbSrc)}" alt="${escapeAttr(f.name)}"` +
          ` loading="lazy" decoding="async"${needsCapture ? ` data-capture="${i}"` : ''}></div>`;
      } else {
        thumbHtml = `<div class="thumb"><div class="icon-placeholder">${extIcon(f.name)}</div></div>`;
      }

      html += `<div class="file-item${sel}" data-idx="${i}" data-path="${escapeAttr(f.path)}">
        ${thumbHtml}
        <div class="name">${escapeHtml(f.name)}</div>
        <div class="meta">${f.isDir ? 'Folder' : formatSize(f.size) + ' ' + renderScore(f.rating)}</div>
      </div>`;
    }
    html += '</div>';
    container.innerHTML = html;
    restoreListScroll(container, previousTop, sameContent);
    startGridCaptures(container, files);
  } else {
    let html = '<table class="file-list"><thead><tr>';
    const sortCols = [
      { key: 'name', label: 'Name', cls: 'col-name' },
      { key: 'size', label: 'Size', cls: 'col-size' },
      { key: 'date', label: 'Date', cls: 'col-date' },
      { key: 'type', label: 'Type', cls: 'col-type' },
      { key: 'rating', label: 'Rating', cls: 'col-rating' },
    ];
    for (const col of sortCols) {
      const active = State.sort === col.key ? ` active` : '';
      const arrow = State.sort === col.key ? (State.order === 'asc' ? ' &#9650;' : ' &#9660;') : '';
      html += `<th class="${col.cls}${active}" data-sort="${col.key}">${col.label}<span class="sort-arrow">${arrow}</span></th>`;
    }
    html += '</tr></thead><tbody>';

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const sel = State.selected.has(f.name) ? ' selected' : '';
      html += `<tr class="${sel}" data-idx="${i}">
        <td class="col-name"><span class="file-icon">${f.isDir ? '\uD83D\uDCC1' : extIcon(f.name)}</span>${escapeHtml(f.name)}</td>
        <td class="col-size">${f.isDir ? '-' : formatSize(f.size)}</td>
        <td class="col-date">${formatDate(f.modTime)}</td>
        <td class="col-type">${f.isDir ? 'Folder' : fileType(f.name)}</td>
        <td class="col-rating">${f.isDir ? '' : (renderScore(f.rating) || '-')}</td>
      </tr>`;
    }
    html += '</tbody></table>';
    container.innerHTML = html;
    restoreListScroll(container, previousTop, sameContent);
  }

  renderSelectionBar();
}

/* Only videos the browser has to decode itself need watching; server-rendered
   thumbnails are plain lazy-loaded images. */
function startGridCaptures(container, files) {
  const pending = container.querySelectorAll('img[data-capture]');
  if (pending.length === 0) return;
  gridThumbQueue = ThumbQueue.create({ root: container });
  pending.forEach(function(img) {
    const f = files[parseInt(img.dataset.capture, 10)];
    if (f) gridThumbQueue.watch(img, f);
  });
}

/* A new column starts ascending, except scores, where the best come first. */
function sortBy(key) {
  if (State.sort === key) State.order = State.order === 'asc' ? 'desc' : 'asc';
  else { State.sort = key; State.order = key === 'rating' ? 'desc' : 'asc'; }
  refresh();
}

/* One listener per event type for the whole list, whatever its size. */
function setupFileListEvents() {
  const container = document.getElementById('file-container');

  function rowIndex(target) {
    const el = target.closest ? target.closest('.file-item, tr[data-idx]') : null;
    return el ? parseInt(el.dataset.idx, 10) : -1;
  }

  container.addEventListener('click', (e) => {
    const th = e.target.closest('th[data-sort]');
    if (th) { sortBy(th.dataset.sort); return; }
    const idx = rowIndex(e.target);
    if (idx >= 0) handleFileClick(e, idx);
  });

  container.addEventListener('dblclick', (e) => {
    const idx = rowIndex(e.target);
    if (idx >= 0) handleFileDblClick(idx);
  });

  container.addEventListener('contextmenu', (e) => {
    const idx = rowIndex(e.target);
    if (idx < 0) return;
    e.preventDefault();
    const files = State.currentFiles();
    if (!files[idx]) return;
    if (!e.ctrlKey && !e.metaKey) {
      State.clearSelection();
      State.selected.add(files[idx].name);
      updateSelectionClasses();
    }
    showContextMenu(e.clientX, e.clientY, files[idx]);
  });
}

function handleFileClick(e, idx) {
  const files = State.currentFiles();
  const f = files[idx];
  if (!f) return;

  if (e.ctrlKey || e.metaKey) {
    State.toggleSelect(f.name);
  } else if (e.shiftKey && State.selected.size > 0) {
    const lastSelected = files.findIndex(f => State.selected.has(f.name));
    if (lastSelected < 0) return;
    State.selectRange(lastSelected, idx);
  } else {
    State.clearSelection();
    State.selected.add(f.name);
  }
  updateSelectionClasses();
}

function handleFileDblClick(idx) {
  const files = State.currentFiles();
  const f = files[idx];
  if (!f) return;

  if (f.isDir) {
    navigateTo(f.path);
  } else if (f.mimeType?.startsWith('image/') || f.mimeType?.startsWith('video/')) {
    openPreview(files, idx);
  } else {
    // Download
    const a = document.createElement('a');
    a.href = API.downloadUrl(f.path);
    a.download = f.name;
    a.click();
  }
}

function showContextMenu(x, y, file) {
  const existing = document.querySelector('.context-menu');
  if (existing) existing.remove();

  const isDir = file.isDir;
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';

  const items = [
    { label: 'Open', icon: '\uD83D\uDCC2', action: () => {
      if (isDir) navigateTo(file.path);
      else if (file.mimeType?.startsWith('image/') || file.mimeType?.startsWith('video/')) {
        openPreview(State.currentFiles(), State.currentFiles().indexOf(file));
      } else { window.open(API.downloadUrl(file.path), '_blank'); }
    }},
    { label: 'Preview', shortcut: 'Space', icon: '\uD83D\uDD0D', action: () => {
      const files = State.currentFiles();
      const idx = files.indexOf(file);
      if (idx >= 0) openPreview(files, idx);
    }},
    null,
    { label: 'Rename', shortcut: 'F2', icon: '\u270F\uFE0F', action: () => Dialogs.rename(file) },
    { label: 'Download', icon: '\u2B07\uFE0F', action: () => {
      const a = document.createElement('a');
      a.href = API.downloadUrl(file.path);
      a.download = file.name;
      a.click();
    }},
    null,
    { label: 'Cut', shortcut: 'Ctrl+X', icon: '\u2702\uFE0F', action: () => {
      State.clipboard = { paths: [file.path], action: 'move' };
      Toast.info('Cut to clipboard');
    }},
    { label: 'Copy', shortcut: 'Ctrl+C', icon: '\uD83D\uDCCB', action: () => {
      State.clipboard = { paths: [file.path], action: 'copy' };
      Toast.info('Copied to clipboard');
    }},
    { label: 'Paste', shortcut: 'Ctrl+V', icon: '\uD83D\uDCC3', action: () => {
      if (State.clipboard) Dialogs.copyMove(State.clipboard.paths);
    }},
    null,
    { label: 'Delete', shortcut: 'Del', icon: '\uD83D\uDDD1\uFE0F', cls: 'danger',
      action: () => Dialogs.deleteConfirm([file.path]) },
    { label: 'Properties', icon: '\u2139\uFE0F', action: async () => {
      const info = await API.info(file.path);
      if (info.success) {
        const d = info.data.file;
        alert([
          `Name: ${d.name}`,
          `Path: ${d.path}`,
          `Size: ${formatSize(d.size)}`,
          `Modified: ${formatDate(d.modTime)}`,
          `Type: ${d.mimeType || (d.isDir ? 'Folder' : 'File')}`,
          `Mode: ${d.mode}`,
        ].join('\n'));
      }
    }},
  ];

  for (const item of items) {
    if (item === null) {
      const sep = document.createElement('div');
      sep.className = 'menu-sep';
      menu.appendChild(sep);
    } else {
      const btn = document.createElement('button');
      btn.className = `menu-item${item.cls ? ' ' + item.cls : ''}`;
      btn.innerHTML = `<span>${item.icon || ''}</span> ${item.label}${item.shortcut ? `<span class="shortcut">${item.shortcut}</span>` : ''}`;
      btn.onclick = () => { menu.remove(); item.action(); };
      menu.appendChild(btn);
    }
  }

  document.body.appendChild(menu);

  const close = (e) => {
    if (!menu.contains(e.target)) menu.remove();
  };
  setTimeout(() => document.addEventListener('click', close, { once: true }), 0);

  // Keep within viewport
  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) menu.style.left = (window.innerWidth - rect.width - 8) + 'px';
  if (rect.bottom > window.innerHeight) menu.style.top = (window.innerHeight - rect.height - 8) + 'px';
}

function renderBreadcrumb(path) {
  const bar = document.getElementById('breadcrumb-bar');
  const parts = path.split('/').filter(Boolean);

  let html = `<span class="breadcrumb-item" data-path="/">&#x1F3E0;</span>`;
  let current = '';
  for (const part of parts) {
    current += '/' + part;
    html += `<span class="breadcrumb-sep">/</span>`;
    html += `<span class="breadcrumb-item" data-path="${escapeAttr(current)}">${escapeHtml(part)}</span>`;
  }
  bar.innerHTML = html;

  bar.querySelectorAll('.breadcrumb-item').forEach(el => {
    el.addEventListener('click', () => navigateTo(el.dataset.path));
  });
}

function renderSelectionBar() {
  const bar = document.getElementById('selection-bar');
  const count = State.selected.size;
  const files = State.selectedFiles();

  if (count === 0) {
    bar.innerHTML = `<div class="count">${State.currentFiles().length} item${State.currentFiles().length !== 1 ? 's' : ''}</div>`;
    return;
  }

  bar.innerHTML = `
    <div class="count">${count} selected</div>
    <div class="spacer"></div>
    <button class="btn" id="sel-download"><span>&#x2B07;&#xFE0F;</span> Download</button>
    <button class="btn" id="sel-move"><span>&#x2702;&#xFE0F;</span> Move</button>
    <button class="btn" id="sel-copy"><span>&#x1F4CB;</span> Copy</button>
    <button class="btn btn-danger" id="sel-delete"><span>&#x1F5D1;</span> Delete</button>
    <button class="btn" id="sel-clear">Clear</button>
  `;

  const paths = files.map(f => f.path);
  bar.querySelector('#sel-download').onclick = () => {
    files.forEach(f => {
      const a = document.createElement('a');
      a.href = API.downloadUrl(f.path);
      a.download = f.name;
      a.click();
    });
  };
  bar.querySelector('#sel-move').onclick = () => {
    State.clipboard = { paths, action: 'move' };
    Dialogs.copyMove(paths);
  };
  bar.querySelector('#sel-copy').onclick = () => {
    State.clipboard = { paths, action: 'copy' };
    Dialogs.copyMove(paths);
  };
  bar.querySelector('#sel-delete').onclick = () => Dialogs.deleteConfirm(paths);
  bar.querySelector('#sel-clear').onclick = () => { State.clearSelection(); updateSelectionClasses(); };
}

function renderToolbar() {
  const toolbar = document.getElementById('toolbar');

  const sortOptions = [
    { key: 'name', label: 'Name' },
    { key: 'size', label: 'Size' },
    { key: 'date', label: 'Date' },
    { key: 'type', label: 'Type' },
    { key: 'rating', label: 'Score' },
  ];

  let sortHtml = '<div class="sort-controls">';
  for (const opt of sortOptions) {
    const active = State.sort === opt.key ? ' active' : '';
    sortHtml += `<button class="sort-btn${active}" data-sort="${opt.key}">${opt.label}</button>`;
  }
  sortHtml += '</div>';

  const viewGrid = State.view === 'grid' ? ' active' : '';
  const viewList = State.view === 'list' ? ' active' : '';

  toolbar.innerHTML = `
    <div class="brand" id="brand"><span>&#x1F333;</span> ArborForge</div>
    <div class="search-box">
      <input type="text" id="search-bar" placeholder="Search files..." autocomplete="off" value="${escapeAttr(State.searchQuery)}">
      <button class="search-clear" id="search-clear" style="display:${State.searchQuery ? 'block' : 'none'}">&times;</button>
    </div>
    <div class="btn-group">
      <button class="btn" id="new-folder" title="New folder"><span>&#x1F4C1;</span><span class="label"> New</span></button>
      <button class="btn" id="go-up" title="Go to parent folder"><span>&#x2191;</span><span class="label"> Up</span></button>
      <button class="btn" id="refresh-btn" title="Refresh"><span>&#x21BB;</span><span class="label"> Refresh</span></button>
    </div>
    <div class="spacer"></div>
    ${sortHtml}
    <div class="view-toggle">
      <button class="btn btn-icon${viewGrid}" id="view-grid" title="Grid view">&#x25A6;</button>
      <button class="btn btn-icon${viewList}" id="view-list" title="List view">&#x2630;</button>
    </div>
    <button class="btn" id="mass-preview-btn" title="Mass preview media"><span>&#x25A3;</span><span class="label"> Mass Preview</span></button>
    <button class="btn" id="compare-btn" title="Side-by-side compare"><span>&#x2694;&#xFE0F;</span><span class="label"> Compare</span></button>
    <button class="btn" id="logout-btn" title="Logout"><span>&#x23FB;</span><span class="label"> Logout</span></button>
    <div class="drive-info" id="drive-info"></div>
  `;

  document.getElementById('brand').onclick = () => navigateTo('/');
  document.getElementById('new-folder').onclick = () => Dialogs.mkdir(State.path);
  document.getElementById('go-up').onclick = goUp;
  document.getElementById('refresh-btn').onclick = () => refresh();
  document.getElementById('logout-btn').onclick = async () => {
    await API.logout();
    document.getElementById('app').innerHTML = '';
    renderLogin();
  };

  // Sort buttons
  toolbar.querySelectorAll('.sort-btn').forEach((btn) => {
    btn.addEventListener('click', () => sortBy(btn.dataset.sort));
  });

  document.getElementById('view-grid').onclick = () => { State.view = 'grid'; State.saveView(); renderFileList(); };
  document.getElementById('view-list').onclick = () => { State.view = 'list'; State.saveView(); renderFileList(); };
  document.getElementById('mass-preview-btn').onclick = () => openMassPreview();
  document.getElementById('compare-btn').onclick = () => openSideBySide();

  const searchBar = document.getElementById('search-bar');
  let searchTimeout = null;
  searchBar.oninput = () => {
    clearTimeout(searchTimeout);
    const q = searchBar.value.trim();
    document.getElementById('search-clear').style.display = q ? 'block' : 'none';
    if (q.length >= 2) {
      searchTimeout = setTimeout(() => doSearch(q), 300);
    } else if (q.length === 0) {
      clearSearch();
    }
  };
  searchBar.onkeydown = (e) => {
    if (e.key !== 'Escape' && e.key !== 'Enter') return;
    clearTimeout(searchTimeout);
    const q = searchBar.value.trim();
    if (e.key === 'Escape') clearSearch();
    else if (q.length > 0) doSearch(q);
  };

  document.getElementById('search-clear').onclick = () => {
    clearTimeout(searchTimeout);
    clearSearch();
  };
}

function renderDriveInfoFrom(di) {
  const el = document.getElementById('drive-info');
  if (!di) { el.innerHTML = ''; return; }
  const used = di.total - di.free;
  const pct = di.total > 0 ? (used / di.total * 100) : 0;
  const color = pct > 90 ? '#e74c3c' : pct > 70 ? '#f39c12' : '#6c5ce7';
  el.innerHTML = '<span>' + formatSize(di.free) + ' free</span>' +
    '<div class="drive-bar"><div class="drive-bar-fill" style="width:' + pct.toFixed(0) + '%;background:' + color + '"></div></div>';
}

async function doSearch(query) {
  State.searchQuery = query;
  State.clearSelection();
  updateSelectionClasses();
  const searchBar = document.getElementById('search-bar');
  if (searchBar.value.trim() !== query) searchBar.value = query;
  await loadFileList();
}

/* Back to the folder. It is listed again because the sort order or the files
   may have changed while the results were showing. */
function clearSearch() {
  if (State.searchQuery) {
    State.searchResults = null;
    State.searchQuery = '';
    State.clearSelection();
    refresh();
  }
  const searchBar = document.getElementById('search-bar');
  searchBar.value = '';
  document.getElementById('search-clear').style.display = 'none';
  searchBar.focus();
}

/* ==================== NAVIGATION ==================== */

function navigateTo(path) {
  State.path = path;
  State.savePath();
  State.clearSelection();
  State.searchResults = null;
  State.searchQuery = '';
  document.getElementById('search-bar').value = '';
  refresh();
}

async function refresh() {
  renderBreadcrumb(State.path);
  renderToolbar();

  const container = document.getElementById('file-container');
  /* Re-listing the same view keeps the current rows on screen: no flash, and
     the scroll position survives because the container never empties. */
  const sameContent = listContentKey() === renderedListKey && container.querySelector('.file-grid, .file-list');
  const refreshBtn = document.getElementById('refresh-btn');
  if (sameContent) {
    if (refreshBtn) refreshBtn.classList.add('is-busy');
  } else {
    container.innerHTML = '<div style="padding:40px;text-align:center;color:var(--text3)">Loading...</div>';
    renderedListKey = null;
  }

  await loadFileList();
  if (refreshBtn) refreshBtn.classList.remove('is-busy');
}

let latestListRequest = 0;

/* Fetches and renders what State asks for: the search results while a search
   is active, the folder otherwise. Only the latest request may render, so a
   slow response cannot replace the list with one in an outdated order. */
async function loadFileList() {
  const request = ++latestListRequest;
  const searching = !!State.searchQuery;
  const res = searching
    ? await API.search(State.searchQuery, State.path, State.sort, State.order)
    : await API.list(State.path, State.sort, State.order);
  if (request !== latestListRequest) return;

  if (!res.success) {
    State.files = [];
    State.searchResults = null;
    document.getElementById('file-container').innerHTML = `<div class="empty-state">
      <div class="icon">&#x26A0;&#xFE0F;</div>
      <h3>Error</h3>
      <p>${escapeHtml(res.error || (searching ? 'Search failed' : 'Failed to load directory'))}</p>
    </div>`;
    return;
  }

  if (searching) State.searchResults = res.data.files;
  else State.files = res.data.files;
  if (res.data.driveInfo) renderDriveInfoFrom(res.data.driveInfo);
  if (typeof res.data.videoThumbs === 'boolean') State.serverVideoThumbs = res.data.videoThumbs;
  renderFileList();
}

function goUp() {
  if (State.path === '/') return;
  const parent = State.path.substring(0, State.path.lastIndexOf('/'));
  navigateTo(parent || '/');
}

/* ==================== DRAG AND DROP ==================== */

function setupDragDrop() {
  const container = document.getElementById('file-container');

  container.addEventListener('dragenter', (e) => {
    e.preventDefault();
    container.classList.add('drag-over');
  });

  container.addEventListener('dragover', (e) => {
    e.preventDefault();
    container.classList.add('drag-over');
  });

  container.addEventListener('dragleave', (e) => {
    e.preventDefault();
    container.classList.remove('drag-over');
  });

  container.addEventListener('drop', async (e) => {
    e.preventDefault();
    container.classList.remove('drag-over');

    const files = e.dataTransfer.files;
    if (files.length === 0) return;

    // Check if files are being dragged from the OS (upload) or within the page
    if (e.dataTransfer.types.includes('text/uri-list') || e.dataTransfer.types.includes('Files')) {
      if (e.dataTransfer.items) {
        const hasFile = Array.from(e.dataTransfer.items).some(item => item.kind === 'file');
        if (!hasFile) return;
      }
      await uploadFiles(State.path, files);
    }
  });
}

async function uploadFiles(path, fileList) {
  const formData = new FormData();
  let totalSize = 0;
  for (const file of fileList) {
    formData.append('files', file);
    totalSize += file.size;
  }

  // Progress overlay
  const overlay = document.createElement('div');
  overlay.className = 'progress-overlay';
  overlay.innerHTML = `
    <div class="progress-card">
      <h3>Uploading ${fileList.length} file${fileList.length > 1 ? 's' : ''}...</h3>
      <div class="progress-bar"><div class="progress-bar-fill" id="upload-progress"></div></div>
      <div class="status" id="upload-status">Preparing...</div>
    </div>`;
  document.body.appendChild(overlay);

  try {
    const res = await API.upload(path, formData);
    overlay.remove();
    if (res.success) {
      Toast.success(`Uploaded ${fileList.length} file${fileList.length > 1 ? 's' : ''}`);
      refresh();
    } else {
      Toast.error(res.error || 'Upload failed');
    }
  } catch (err) {
    overlay.remove();
    Toast.error('Upload failed: ' + err.message);
  }
}

/* ==================== KEYBOARD SHORTCUTS ==================== */

function setupKeyboardShortcuts() {
  Kb.bind('Ctrl+A', () => { State.selectAll(); updateSelectionClasses(); });
  Kb.bind('Ctrl+C', () => {
    const files = State.selectedFiles();
    if (files.length > 0) {
      State.clipboard = { paths: files.map(f => f.path), action: 'copy' };
      Toast.info('Copied to clipboard');
    }
  });
  Kb.bind('Ctrl+X', () => {
    const files = State.selectedFiles();
    if (files.length > 0) {
      State.clipboard = { paths: files.map(f => f.path), action: 'move' };
      Toast.info('Cut to clipboard');
    }
  });
  Kb.bind('Ctrl+V', () => {
    if (State.clipboard) Dialogs.copyMove(State.clipboard.paths);
  });
  Kb.bind('Delete', () => {
    const files = State.selectedFiles();
    if (files.length > 0) Dialogs.deleteConfirm(files.map(f => f.path));
  });
  Kb.bind('F2', () => {
    const files = State.selectedFiles();
    if (files.length === 1) Dialogs.rename(files[0]);
  });
  Kb.bind('Space', () => {
    const files = State.selectedFiles();
    if (files.length === 1) {
      const allFiles = State.currentFiles();
      const idx = allFiles.indexOf(files[0]);
      if (idx >= 0) openPreview(allFiles, idx);
    }
  });
  Kb.bind('Enter', () => {
    const files = State.selectedFiles();
    if (files.length === 1) {
      if (files[0].isDir) navigateTo(files[0].path);
      else handleFileDblClick(State.currentFiles().indexOf(files[0]));
    }
  });
  Kb.bind('ArrowUp', () => {
    const files = State.currentFiles();
    if (files.length === 0) return;
    const sorted = [...files];
    const lastSelected = State.selected.size > 0 ? sorted.findIndex(f => State.selected.has(f.name)) : 0;
    const newIdx = lastSelected > 0 ? lastSelected - 1 : sorted.length - 1;
    State.clearSelection();
    State.selected.add(sorted[newIdx].name);
    updateSelectionClasses();
    document.querySelector(`[data-idx="${newIdx}"]`)?.scrollIntoView({ block: 'nearest' });
  });
  Kb.bind('ArrowDown', () => {
    const files = State.currentFiles();
    if (files.length === 0) return;
    const sorted = [...files];
    const lastSelected = State.selected.size > 0 ? sorted.findIndex(f => State.selected.has(f.name)) : -1;
    const newIdx = lastSelected < sorted.length - 1 ? lastSelected + 1 : 0;
    State.clearSelection();
    State.selected.add(sorted[newIdx].name);
    updateSelectionClasses();
    document.querySelector(`[data-idx="${newIdx}"]`)?.scrollIntoView({ block: 'nearest' });
  });
  Kb.bind('Home', () => { navigateTo('/'); });
  Kb.bind('Backspace', () => { goUp(); });
}

/* ==================== INITIALIZATION ==================== */

async function initApp() {
  const app = document.getElementById('app');
  app.innerHTML = `
    <div class="toolbar" id="toolbar"></div>
    <div class="breadcrumb-bar" id="breadcrumb-bar"></div>
    <div class="selection-bar" id="selection-bar"></div>
    <div class="file-container" id="file-container"></div>`;

  State.init();
  Kb.init();
  setupKeyboardShortcuts();
  setupFileListEvents();
  setupDragDrop();

  await refresh();
}

async function main() {
  Toast.init();

  const authenticated = await API.check();
  if (authenticated) {
    initApp();
  } else {
    renderLogin();
  }
}

document.addEventListener('DOMContentLoaded', main);
