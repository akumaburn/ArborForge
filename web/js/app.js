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
  search(q, path) {
    const p = new URLSearchParams({ q, path: path || '/' });
    return this.request('GET', `/api/search?${p}`);
  },
  thumbnail(path, size) {
    const p = new URLSearchParams({ path, size: size || 256 });
    return `/api/thumb?${p}`;
  },
  streamUrl(path) { return `/api/files/stream?path=${encodeURIComponent(path)}`; },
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
      const key = [];
      if (e.ctrlKey || e.metaKey) key.push('Ctrl');
      if (e.shiftKey) key.push('Shift');
      if (e.altKey) key.push('Alt');
      key.push(e.key);
      const combo = key.join('+');
      const handler = this.bindings[combo];
      if (handler) { e.preventDefault(); handler(e); }
    });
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

const State = {
  path: '/',
  files: [],
  selected: new Set(),
  sort: 'name',
  order: 'asc',
  view: 'grid',
  searchQuery: '',
  searchResults: null,
  clipboard: null,

  init() {
    const saved = localStorage.getItem('arborforge-view');
    if (saved) this.view = saved;
  },
  saveView() { localStorage.setItem('arborforge-view', this.view); },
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
        <input type="text" id="rename-input" value="${escapeHtml(file.name)}">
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
        <input type="text" id="copymove-input" value="${escapeHtml(State.path)}">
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
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

let currentPreviewIndex = -1;
let previewFiles = [];
let previewOverlay = null;
let previewKeyHandler = null;

function getCurrentPreviewFile() {
  return previewFiles[currentPreviewIndex] || null;
}

function refreshPreviewContent() {
  const file = getCurrentPreviewFile();
  if (!file) { closePreview(); return; }

  const header = previewOverlay.querySelector('.modal-info .filename');
  const details = previewOverlay.querySelector('.modal-info .details');
  const contentArea = previewOverlay.querySelector('.preview-content');

  header.textContent = file.name;
  details.textContent = `${formatSize(file.size)} · ${file.mimeType || 'Unknown'}`;

  const isImage = file.mimeType?.startsWith('image/');
  const isVideo = file.mimeType?.startsWith('video/');

  let contentHtml = '';
  if (isImage) {
    contentHtml = `<img src="${API.streamUrl(file.path)}" alt="${escapeHtml(file.name)}" draggable="false">`;
  } else if (isVideo) {
    contentHtml = `<video src="${API.streamUrl(file.path)}" controls autoplay loop preload="metadata" key="preview-${currentPreviewIndex}"></video>`;
  } else {
    contentHtml = `<div style="padding:40px;text-align:center;color:var(--text2)">
      <div style="font-size:64px;margin-bottom:16px">${extIcon(file.name, file.isDir)}</div>
      <div>${escapeHtml(file.name)}</div>
      <div style="font-size:12px;margin-top:8px">Preview not available for this file type</div>
    </div>`;
  }
  contentArea.innerHTML = contentHtml;

  const prevBtn = previewOverlay.querySelector('#preview-prev');
  const nextBtn = previewOverlay.querySelector('#preview-next');
  if (prevBtn) prevBtn.style.display = currentPreviewIndex > 0 ? '' : 'none';
  if (nextBtn) nextBtn.style.display = currentPreviewIndex < previewFiles.length - 1 ? '' : 'none';
}

function closePreview() {
  if (previewOverlay) {
    document.removeEventListener('keydown', previewKeyHandler);
    previewOverlay.remove();
    previewOverlay = null;
  }
}

const MASS_PAGE_SIZE = 9;

function openMassPreview() {
  closePreview();
  const mediaFiles = State.files.filter(f => {
    if (f.isDir) return false;
    const m = f.mimeType || '';
    return m.startsWith('image/') || m.startsWith('video/');
  });
  if (mediaFiles.length === 0) { Toast.info('No media files in this folder'); return; }

  const checked = new Set();
  let lastClickedIdx = -1;
  let currentPage = 0;
  const totalPages = Math.ceil(mediaFiles.length / MASS_PAGE_SIZE);
  let gridCols = 3;

  const overlay = document.createElement('div');
  overlay.className = 'mass-preview-overlay';
  const grid = document.createElement('div');
  grid.className = 'mass-preview-grid';

  function pageStart() { return currentPage * MASS_PAGE_SIZE; }
  function pageEnd() { return Math.min(pageStart() + MASS_PAGE_SIZE, mediaFiles.length); }
  function pageFiles() { return mediaFiles.slice(pageStart(), pageEnd()); }

  function layoutGrid(files) {
    if (files.length === 0) return;
    const headerH = overlay.querySelector('.mass-preview-header')?.offsetHeight || 48;
    const barH = overlay.querySelector('.mass-preview-bar')?.offsetHeight || 48;
    const gap = 10;
    const pad = 12;
    const availW = window.innerWidth - pad * 2;
    const availH = window.innerHeight - headerH - barH - pad * 2;
    const numRows = Math.ceil(files.length / gridCols);
    const rowGapTotal = (numRows - 1) * gap;
    const colGapTotal = (gridCols - 1) * gap;
    const cellH = Math.floor((availH - rowGapTotal) / numRows);
    const cellW = Math.floor((availW - colGapTotal) / gridCols);
    grid.style.gridTemplateColumns = `repeat(${gridCols}, ${cellW}px)`;
    grid.style.gridAutoRows = `${cellH}px`;
  }

  async function estimateCols() {
    const files = pageFiles();
    if (files.length === 0) return;
    const f = files[0];
    try {
      if (f.mimeType?.startsWith('video/')) {
        const v = document.createElement('video');
        v.preload = 'metadata'; v.muted = true;
        v.src = API.streamUrl(f.path);
        await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = rej; setTimeout(rej, 5000); });
        const ar = v.videoWidth / v.videoHeight;
        v.remove();
        gridCols = ar < 0.75 ? 2 : ar > 1.8 ? 4 : 3;
      } else {
        const img = new Image();
        img.src = API.thumbnail(f.path, 320);
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; setTimeout(rej, 5000); });
        const ar = img.naturalWidth / img.naturalHeight;
        gridCols = ar < 0.75 ? 2 : ar > 1.8 ? 4 : 3;
      }
    } catch { gridCols = 3; }
  }

  function render() {
    const files = pageFiles();
    const offset = pageStart();
    grid.innerHTML = '';

    for (let i = 0; i < files.length; i++) {
      const fi = files[i];
      const globalIdx = offset + i;
      const isVideo = fi.mimeType?.startsWith('video/');
      const isChecked = checked.has(globalIdx) ? ' checked' : '';
      const thumbSrc = API.thumbnail(fi.path, 320);

      const item = document.createElement('div');
      item.className = `mass-preview-item${isChecked}`;
      item.dataset.idx = globalIdx;
      item.innerHTML = `
        <div class="check-wrap"><input type="checkbox"${isChecked ? ' checked' : ''}></div>
        ${isVideo
          ? `<video class="preview-media" src="${API.streamUrl(fi.path)}" muted loop preload="metadata" playsinline></video>`
          : `<img class="preview-media" src="${thumbSrc}" alt="${escapeHtml(fi.name)}" loading="lazy">`
        }
        <div class="file-label">${escapeHtml(fi.name)}</div>`;
      grid.appendChild(item);
    }

    const showPrev = currentPage > 0;
    const showNext = currentPage < totalPages - 1;

    overlay.innerHTML = `
      <div class="mass-preview-header">
        <button class="btn" id="mass-preview-close">&times;</button>
        <h2>Media Preview</h2>
        <span class="count">${mediaFiles.length} file${mediaFiles.length !== 1 ? 's' : ''}</span>
        <div class="spacer"></div>
        <button class="btn" id="mass-prev-page"${showPrev ? '' : ' disabled'}>Prev</button>
        <span class="mass-page-label" style="font-size:12px;color:var(--text3)">${currentPage + 1}/${totalPages}</span>
        <button class="btn" id="mass-next-page"${showNext ? '' : ' disabled'}>Next</button>
        <button class="btn" id="mass-select-all">Select All</button>
        <button class="btn" id="mass-deselect-all">Clear</button>
      </div>`;
    overlay.appendChild(grid);
    const bar = document.createElement('div');
    bar.className = 'mass-preview-bar';
    bar.innerHTML = `
      <span class="selected-count" id="mass-selected-count">${checked.size} selected</span>
      <div class="spacer"></div>
      <button class="btn btn-danger" id="mass-delete-btn"${checked.size === 0 ? ' disabled' : ''}>
        Delete Selected (${checked.size})
      </button>`;
    overlay.appendChild(bar);
    document.body.appendChild(overlay);

    layoutGrid(files);

    overlay.querySelector('#mass-preview-close').onclick = () => overlay.remove();
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    overlay.querySelector('#mass-prev-page').onclick = () => {
      if (currentPage > 0) { currentPage--; overlay.remove(); render(); }
    };
    overlay.querySelector('#mass-next-page').onclick = () => {
      if (currentPage < totalPages - 1) { currentPage++; overlay.remove(); render(); }
    };
    overlay.querySelector('#mass-select-all').onclick = () => {
      checked.clear();
      mediaFiles.forEach((_, i) => checked.add(i));
      overlay.remove(); render();
    };
    overlay.querySelector('#mass-deselect-all').onclick = () => {
      checked.clear();
      overlay.remove(); render();
    };

    const deleteBtn = overlay.querySelector('#mass-delete-btn');
    deleteBtn.onclick = async () => {
      const indices = [...checked].sort((a, b) => b - a);
      const paths = indices.map(i => mediaFiles[i].path);
      if (!confirm(`Delete ${paths.length} file${paths.length !== 1 ? 's' : ''}?`)) return;
      deleteBtn.disabled = true; deleteBtn.textContent = 'Deleting...';
      const res = await API.delete(paths, false);
      if (res.success) {
        for (const i of indices) mediaFiles.splice(i, 1);
        checked.clear();
        if (currentPage >= Math.ceil(mediaFiles.length / MASS_PAGE_SIZE))
          currentPage = Math.max(0, Math.ceil(mediaFiles.length / MASS_PAGE_SIZE) - 1);
        Toast.success(`Deleted ${paths.length} file${paths.length !== 1 ? 's' : ''}`);
        if (mediaFiles.length === 0) { overlay.remove(); refresh(); return; }
        overlay.remove(); render(); refresh();
      } else {
        deleteBtn.disabled = false;
        deleteBtn.textContent = `Delete Selected (${checked.size})`;
        Toast.error(res.error || 'Delete failed');
      }
    };

    const countEl = overlay.querySelector('#mass-selected-count');
    grid.querySelectorAll('.mass-preview-item').forEach(el => {
      const idx = parseInt(el.dataset.idx);
      const cb = el.querySelector('input[type=checkbox]');
      const media = el.querySelector('.preview-media');

      if (media && media.tagName === 'VIDEO') {
        media.play().catch(() => {});
        el.addEventListener('mouseenter', () => { media.muted = false; });
        el.addEventListener('mouseleave', () => { media.muted = true; });
      }

      el.addEventListener('click', (e) => {
        if (e.target.tagName === 'INPUT') return;
        if (e.shiftKey && lastClickedIdx >= 0) {
          const start = Math.min(lastClickedIdx, idx);
          const end = Math.max(lastClickedIdx, idx);
          for (let j = start; j <= end; j++) checked.add(j);
        } else {
          if (checked.has(idx)) checked.delete(idx); else checked.add(idx);
        }
        lastClickedIdx = idx;
        grid.querySelectorAll('.mass-preview-item').forEach(item => {
          const i = parseInt(item.dataset.idx);
          const c = item.querySelector('input[type=checkbox]');
          const isCh = checked.has(i);
          item.classList.toggle('checked', isCh); c.checked = isCh;
        });
        countEl.textContent = `${checked.size} selected`;
        deleteBtn.disabled = checked.size === 0;
        deleteBtn.textContent = `Delete Selected (${checked.size})`;
      });

      cb.addEventListener('change', () => {
        if (cb.checked) checked.add(idx); else checked.delete(idx);
        el.classList.toggle('checked', cb.checked);
        countEl.textContent = `${checked.size} selected`;
        deleteBtn.disabled = checked.size === 0;
        deleteBtn.textContent = `Delete Selected (${checked.size})`;
      });
    });
  }

  estimateCols().then(render);
}

function openPreview(files, index) {
  previewFiles = files || [];
  currentPreviewIndex = index;
  const file = getCurrentPreviewFile();
  if (!file) return;

  closePreview();

  const isImage = file.mimeType?.startsWith('image/');
  const isVideo = file.mimeType?.startsWith('video/');

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'preview-overlay';
  previewOverlay = overlay;

  let contentHtml = '';
  if (isImage) {
    contentHtml = `<img src="${API.streamUrl(file.path)}" alt="${escapeHtml(file.name)}" draggable="false">`;
  } else if (isVideo) {
    contentHtml = `<video src="${API.streamUrl(file.path)}" controls autoplay loop preload="metadata"></video>`;
  } else {
    contentHtml = `<div style="padding:40px;text-align:center;color:var(--text2)">
      <div style="font-size:64px;margin-bottom:16px">${extIcon(file.name, file.isDir)}</div>
      <div>${escapeHtml(file.name)}</div>
      <div style="font-size:12px;margin-top:8px">Preview not available for this file type</div>
    </div>`;
  }

  overlay.innerHTML = `
    <div style="position:relative">
      <button class="modal-close" id="preview-close">&times;</button>
      ${files.length > 1 ? `<button class="modal-nav prev" id="preview-prev">&#8249;</button>` : ''}
      <div class="preview-content">${contentHtml}</div>
      ${files.length > 1 ? `<button class="modal-nav next" id="preview-next">&#8250;</button>` : ''}
      <div class="modal-info">
        <div>
          <div class="filename">${escapeHtml(file.name)}</div>
          <div class="details">${formatSize(file.size)} &middot; ${file.mimeType || 'Unknown'}</div>
        </div>
        <div class="actions">
          <button class="btn" id="preview-download">Download</button>
          <button class="btn" id="preview-delete">Delete</button>
          <button class="btn" id="preview-info-btn">Info</button>
        </div>
      </div>
    </div>`;

  document.body.appendChild(overlay);

  const navTo = (newIndex) => {
    currentPreviewIndex = newIndex;
    refreshPreviewContent();
  };

  overlay.querySelector('#preview-close').onclick = closePreview;
  overlay.querySelector('#preview-download').onclick = () => {
    const f = getCurrentPreviewFile();
    if (!f) return;
    const a = document.createElement('a');
    a.href = API.downloadUrl(f.path);
    a.download = f.name;
    a.click();
  };
  overlay.querySelector('#preview-delete').onclick = async () => {
    const f = getCurrentPreviewFile();
    if (!f || !confirm(`Delete "${f.name}"?`)) return;
    const res = await API.delete([f.path], false);
    if (res.success) {
      previewFiles.splice(currentPreviewIndex, 1);
      if (previewFiles.length === 0) { closePreview(); refresh(); return; }
      if (currentPreviewIndex >= previewFiles.length) currentPreviewIndex = previewFiles.length - 1;
      refreshPreviewContent();
      refresh();
    } else {
      Toast.error(res.error || 'Delete failed');
    }
  };
  overlay.querySelector('#preview-info-btn')?.addEventListener('click', async () => {
    const f = getCurrentPreviewFile();
    if (!f) return;
    const info = await API.info(f.path);
    if (info.success) {
      const d = info.data.file;
      alert([
        `Name: ${d.name}`,
        `Size: ${formatSize(d.size)}`,
        `Modified: ${formatDate(d.modTime)}`,
        `Type: ${d.mimeType || 'Folder'}`,
        `Mode: ${d.mode}`,
      ].join('\n'));
    }
  });

  const prevBtn = overlay.querySelector('#preview-prev');
  const nextBtn = overlay.querySelector('#preview-next');
  if (prevBtn) prevBtn.onclick = () => { if (currentPreviewIndex > 0) navTo(currentPreviewIndex - 1); };
  if (nextBtn) nextBtn.onclick = () => { if (currentPreviewIndex < previewFiles.length - 1) navTo(currentPreviewIndex + 1); };

  overlay.onclick = (e) => {
    if (e.target === overlay) closePreview();
  };

  document.addEventListener('keydown', previewKeyHandler = (e) => {
    if (e.key === 'Escape') { closePreview(); }
    if (e.key === 'ArrowLeft' && currentPreviewIndex > 0) { navTo(currentPreviewIndex - 1); }
    if (e.key === 'ArrowRight' && currentPreviewIndex < previewFiles.length - 1) { navTo(currentPreviewIndex + 1); }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      const f = getCurrentPreviewFile();
      if (f && !f.isDir && confirm(`Delete "${f.name}"?`)) {
        const btn = overlay.querySelector('#preview-delete');
        if (btn) btn.click();
      }
    }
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

function showSearchResults(results, query) {
  State.searchResults = results.files;
  State.searchQuery = query;
  State.clearSelection();
  renderFileList();
  document.getElementById('search-bar').value = query;
}

function renderFileList() {
  const files = State.currentFiles();
  const container = document.getElementById('file-container');
  const view = State.view;
  const hasSelection = State.selected.size > 0;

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
      const thumbSrc = f.isDir ? '' : API.thumbnail(f.path);
      const isVideo = f.mimeType?.startsWith('video/');
      const isImage = f.mimeType?.startsWith('image/');

      let thumbHtml;
      if (f.isDir) {
        thumbHtml = `<div class="thumb"><div class="icon-placeholder">&#x1F4C1;</div></div>`;
      } else if (isImage) {
        thumbHtml = `<div class="thumb"><img src="${thumbSrc}" alt="${escapeHtml(f.name)}" loading="lazy"></div>`;
      } else if (isVideo) {
        thumbHtml = `<div class="thumb"><img src="${thumbSrc}" alt="${escapeHtml(f.name)}" loading="lazy"></div>`;
      } else {
        thumbHtml = `<div class="thumb"><div class="icon-placeholder">${extIcon(f.name)}</div></div>`;
      }

      html += `<div class="file-item${sel}" data-idx="${i}" data-path="${escapeHtml(f.path)}">
        ${thumbHtml}
        <div class="name">${escapeHtml(f.name)}</div>
        <div class="meta">${f.isDir ? 'Folder' : formatSize(f.size)}</div>
      </div>`;
    }
    html += '</div>';
    container.innerHTML = html;

    container.querySelectorAll('.file-item').forEach((el) => {
      el.addEventListener('click', (e) => {
        handleFileClick(e, parseInt(el.dataset.idx));
      });
      el.addEventListener('dblclick', (e) => {
        handleFileDblClick(parseInt(el.dataset.idx));
      });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const idx = parseInt(el.dataset.idx);
        if (!e.ctrlKey && !e.metaKey) {
          State.clearSelection();
          State.selected.add(files[idx].name);
          renderFileList();
        }
        showContextMenu(e.clientX, e.clientY, files[idx]);
      });
    });
  } else {
    let html = '<table class="file-list"><thead><tr>';
    const sortCols = [
      { key: 'name', label: 'Name', cls: 'col-name' },
      { key: 'size', label: 'Size', cls: 'col-size' },
      { key: 'date', label: 'Date', cls: 'col-date' },
      { key: 'type', label: 'Type', cls: 'col-type' },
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
      </tr>`;
    }
    html += '</tbody></table>';
    container.innerHTML = html;

    container.querySelectorAll('th[data-sort]').forEach(th => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (State.sort === key) State.order = State.order === 'asc' ? 'desc' : 'asc';
        else { State.sort = key; State.order = 'asc'; }
        refresh();
      });
    });

    container.querySelectorAll('tr[data-idx]').forEach(tr => {
      tr.addEventListener('click', (e) => {
        handleFileClick(e, parseInt(tr.dataset.idx));
      });
      tr.addEventListener('dblclick', (e) => {
        handleFileDblClick(parseInt(tr.dataset.idx));
      });
      tr.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const idx = parseInt(tr.dataset.idx);
        if (!e.ctrlKey && !e.metaKey) {
          State.clearSelection();
          State.selected.add(files[idx].name);
          renderFileList();
        }
        showContextMenu(e.clientX, e.clientY, files[idx]);
      });
    });
  }

  renderSelectionBar();
}

function handleFileClick(e, idx) {
  const files = State.currentFiles();
  const f = files[idx];
  if (!f) return;

  if (e.ctrlKey || e.metaKey) {
    State.toggleSelect(f.name);
    renderFileList();
  } else if (e.shiftKey && State.selected.size > 0) {
    const lastSelected = files.findIndex(f => State.selected.has(f.name));
    if (lastSelected >= 0) {
      State.selectRange(lastSelected, idx);
      renderFileList();
    }
  } else {
    State.clearSelection();
    State.selected.add(f.name);
    renderFileList();
  }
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
    html += `<span class="breadcrumb-item" data-path="${escapeHtml(current)}">${escapeHtml(part)}</span>`;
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
  bar.querySelector('#sel-clear').onclick = () => { State.clearSelection(); renderFileList(); };
}

function renderToolbar() {
  const toolbar = document.getElementById('toolbar');

  const sortOptions = [
    { key: 'name', label: 'Name' },
    { key: 'size', label: 'Size' },
    { key: 'date', label: 'Date' },
    { key: 'type', label: 'Type' },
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
      <input type="text" id="search-bar" placeholder="Search files..." autocomplete="off" value="${escapeHtml(State.searchQuery)}">
      <button class="search-clear" id="search-clear">&times;</button>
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
    btn.addEventListener('click', () => {
      const key = btn.dataset.sort;
      if (State.sort === key) State.order = State.order === 'asc' ? 'desc' : 'asc';
      else { State.sort = key; State.order = 'asc'; }
      refresh();
    });
  });

  document.getElementById('view-grid').onclick = () => { State.view = 'grid'; State.saveView(); renderFileList(); };
  document.getElementById('view-list').onclick = () => { State.view = 'list'; State.saveView(); renderFileList(); };
  document.getElementById('mass-preview-btn').onclick = () => openMassPreview();

  const searchBar = document.getElementById('search-bar');
  let searchTimeout = null;
  searchBar.oninput = () => {
    clearTimeout(searchTimeout);
    const q = searchBar.value.trim();
    document.getElementById('search-clear').style.display = q ? 'block' : 'none';
    if (q.length >= 2) {
      searchTimeout = setTimeout(() => doSearch(q), 300);
    } else if (q.length === 0 && State.searchQuery) {
      State.searchResults = null;
      State.searchQuery = '';
      renderFileList();
    }
  };
  searchBar.onkeydown = (e) => {
    if (e.key === 'Escape') { searchBar.value = ''; State.searchResults = null; State.searchQuery = ''; renderFileList(); }
    if (e.key === 'Enter' && searchBar.value.trim().length > 0) doSearch(searchBar.value.trim());
  };

  document.getElementById('search-clear').onclick = () => {
    searchBar.value = '';
    State.searchResults = null;
    State.searchQuery = '';
    renderFileList();
    searchBar.focus();
  };
}

function renderDriveInfo(path) {
  const el = document.getElementById('drive-info');
  API.list(path, State.sort, State.order).then(res => {
    if (!res.success || !res.data.driveInfo) { el.innerHTML = ''; return; }
    const di = res.data.driveInfo;
    const used = di.total - di.free;
    const pct = di.total > 0 ? (used / di.total * 100) : 0;
    const color = pct > 90 ? '#e74c3c' : pct > 70 ? '#f39c12' : '#6c5ce7';
    el.innerHTML = `
      <span>${formatSize(di.free)} free</span>
      <div class="drive-bar"><div class="drive-bar-fill" style="width:${pct.toFixed(0)}%;background:${color}"></div></div>
    `;
  });
}

let currentSearchPromise = null;

async function doSearch(query) {
  const promise = API.search(query, State.path);
  currentSearchPromise = promise;
  const res = await promise;
  if (promise !== currentSearchPromise) return;
  if (res.success) {
    showSearchResults(res.data, query);
  }
}

/* ==================== NAVIGATION ==================== */

function navigateTo(path) {
  State.path = path;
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
  container.innerHTML = '<div style="padding:40px;text-align:center;color:var(--text3)">Loading...</div>';

  let res;
  if (State.searchQuery) {
    res = await API.search(State.searchQuery, State.path);
    if (res.success) {
      State.searchResults = res.data.files;
    }
  } else {
    res = await API.list(State.path, State.sort, State.order);
    if (res.success) {
      State.files = res.data.files || [];
    }
  }
  if (res.success) {
    renderDriveInfo(State.path);
  } else {
    State.files = [];
    container.innerHTML = `<div class="empty-state">
      <div class="icon">&#x26A0;&#xFE0F;</div>
      <h3>Error</h3>
      <p>${escapeHtml(res.error || 'Failed to load directory')}</p>
    </div>`;
    return;
  }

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
  Kb.bind('Ctrl+A', () => { State.selectAll(); renderFileList(); });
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
    renderFileList();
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
    renderFileList();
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
