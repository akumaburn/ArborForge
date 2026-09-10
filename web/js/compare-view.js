/* Pairwise compare view: two media files side by side with synced playback.
   Depends on globals from app.js: API, Toast, escapeHtml, escapeAttr, extIcon,
   formatSize, estimateFps, renderScore, parentDirOf, setFileRating,
   isVideoFile, isImageFile — and on FilePicker for swapping the compared file. */

var CMP_SEP = ' · ';
var CMP_SYNC_TOLERANCE = 0.3;
var CMP_SCORE_STEPS = [-10, -1, 1, 10];

const CompareView = {
  /* options: { left, right, onDelete(file), onClose({ ratingsChanged }) } */
  open: function(options) {
    var opts = options || {};
    if (!opts.left || !opts.right) return;

    var left = opts.left;
    var right = opts.right;
    var anchorPath = opts.left.path;
    var syncEnabled = true;
    var audioSide = 'left';
    var ratingsChanged = false;
    var closed = false;

    var overlay = document.createElement('div');
    overlay.className = 'compare-overlay compare-pair';
    document.body.appendChild(overlay);

    function fileFor(side) { return side === 'left' ? left : right; }
    function mediaEl(side) { return overlay.querySelector('#cmp-media-' + side); }
    function videoEl(side) {
      var el = mediaEl(side);
      return el && el.tagName === 'VIDEO' ? el : null;
    }
    function bothVideo() { return isVideoFile(left) && isVideoFile(right); }
    function otherSide() { return left.path === anchorPath ? 'right' : 'left'; }

    /* ---------- playback ---------- */

    function eachVideo(fn) {
      ['left', 'right'].forEach(function(side) {
        var v = videoEl(side);
        if (v) fn(v, side);
      });
    }

    function startPlayback() {
      eachVideo(function(v) {
        var p = v.play();
        if (p && p['catch']) {
          p['catch'](function() {
            v.muted = true;
            v.play()['catch'](function() {});
          });
        }
      });
    }

    function pauseAll() { eachVideo(function(v) { v.pause(); }); }

    function togglePlayBoth() {
      var anyPlaying = false;
      eachVideo(function(v) { if (!v.paused) anyPlaying = true; });
      if (anyPlaying) pauseAll(); else startPlayback();
    }

    function restartBoth() {
      eachVideo(function(v) {
        try { v.currentTime = 0; } catch (e) { /* not seekable yet */ }
      });
      startPlayback();
    }

    function releaseMedia() {
      eachVideo(function(v) {
        v.pause();
        v.removeAttribute('src');
        v.load();
      });
    }

    function applySyncState() {
      var linked = syncEnabled && bothVideo();
      eachVideo(function(v) { v.loop = !linked; });
      var btn = overlay.querySelector('[data-act="sync"]');
      if (btn) btn.classList.toggle('active', syncEnabled);
    }

    function toggleSync() {
      syncEnabled = !syncEnabled;
      applySyncState();
      if (syncEnabled) {
        var master = videoEl('left');
        var slave = videoEl('right');
        if (master && slave) mirror(master, slave);
      }
    }

    var mirroring = false;

    function mirror(master, slave) {
      if (!syncEnabled || mirroring || !master || !slave) return;
      mirroring = true;
      if (Math.abs(master.currentTime - slave.currentTime) > CMP_SYNC_TOLERANCE) {
        try { slave.currentTime = master.currentTime; } catch (e) { /* not seekable yet */ }
      }
      if (master.paused && !slave.paused) slave.pause();
      if (!master.paused && slave.paused) slave.play()['catch'](function() {});
      mirroring = false;
    }

    function wireSync() {
      var vL = videoEl('left');
      var vR = videoEl('right');
      if (!vL || !vR) return;

      ['seeked', 'play', 'pause'].forEach(function(evt) {
        vL.addEventListener(evt, function() { mirror(vL, vR); });
        vR.addEventListener(evt, function() { mirror(vR, vL); });
      });
      vL.addEventListener('ratechange', function() { if (syncEnabled) vR.playbackRate = vL.playbackRate; });
      vR.addEventListener('ratechange', function() { if (syncEnabled) vL.playbackRate = vR.playbackRate; });
      /* Left is the drift master so the two never fight over the timeline. */
      vL.addEventListener('timeupdate', function() {
        if (!syncEnabled || vL.paused || vL.seeking || vR.seeking) return;
        mirror(vL, vR);
      });
      /* Clips of different length are restarted together instead of looping apart. */
      vL.addEventListener('ended', function() { if (syncEnabled) restartBoth(); });
      vR.addEventListener('ended', function() { if (syncEnabled) restartBoth(); });
    }

    function setAudioSide(side) {
      audioSide = audioSide === side ? null : side;
      applyAudio();
    }

    function applyAudio() {
      ['left', 'right'].forEach(function(side) {
        var v = videoEl(side);
        var on = audioSide === side;
        if (v) v.muted = !on;
        var btn = overlay.querySelector('[data-act="audio"][data-side="' + side + '"]');
        if (btn) {
          btn.classList.toggle('active', on);
          btn.innerHTML = on ? '&#x1F50A;' : '&#x1F507;';
          btn.title = on ? 'Mute this side' : 'Play audio from this side';
        }
      });
    }

    /* ---------- ratings ---------- */

    function scoreMarkup(file) {
      return file.rating > 0 ? renderScore(file.rating) : '<span class="score-badge score-none">&ndash;</span>';
    }

    function adjustScore(side, delta) {
      var file = fileFor(side);
      var next = Math.max(0, Math.min(100, (file.rating || 0) + delta));
      if (next === (file.rating || 0)) return;
      setFileRating(file, next);
      ratingsChanged = true;
      var holder = overlay.querySelector('#cmp-score-' + side);
      if (holder) holder.innerHTML = scoreMarkup(file);
    }

    /* ---------- file swapping / deleting ---------- */

    function swapSides() {
      var tmp = left;
      left = right;
      right = tmp;
      render();
    }

    function requestChange(side, closeIfCancelled) {
      var target = side || otherSide();
      var reference = fileFor(target);
      pauseAll();
      suspendKeys();
      FilePicker.open({
        title: 'Compare with...',
        startPath: parentDirOf(reference.path),
        excludePath: anchorPath,
        onCancel: function() {
          resumeKeys();
          if (closeIfCancelled) close();
          else startPlayback();
        },
        onPick: function(file) {
          resumeKeys();
          if (target === 'left') left = file; else right = file;
          render();
        },
      });
    }

    function deleteSide(side) {
      var file = fileFor(side);
      if (!confirm('Delete "' + file.name + '"?')) return;
      API.delete([file.path], false).then(function(res) {
        if (!res || !res.success) {
          Toast.error((res && res.error) || 'Delete failed');
          return;
        }
        Toast.success('Deleted ' + file.name);
        if (opts.onDelete) opts.onDelete(file);
        if (file.path === anchorPath) { close(); return; }
        requestChange(side, true);
      });
    }

    /* ---------- rendering ---------- */

    function headerHtml() {
      var syncControls = bothVideo()
        ? '<button class="btn' + (syncEnabled ? ' active' : '') + '" data-act="sync" title="Keep both clips in sync (S)">Sync</button>' +
          '<button class="btn" data-act="restart" title="Restart both (R)">Restart</button>'
        : '';
      return '<div class="compare-header">' +
        '<button class="btn" data-act="close" title="Back to player (Esc)">&times;</button>' +
        '<h2>Compare</h2>' +
        '<span class="progress">Space play/pause &middot; S sync &middot; R restart &middot; X swap</span>' +
        '<div class="spacer"></div>' +
        syncControls +
        '<button class="btn" data-act="swap" title="Swap sides">Swap</button>' +
        '<button class="btn" data-act="change" title="Compare with a different file">Change File</button>' +
      '</div>';
    }

    function mediaHtml(side, file) {
      var id = 'cmp-media-' + side;
      if (isVideoFile(file)) {
        return '<video id="' + id + '" class="compare-media" src="' + escapeAttr(API.streamUrl(file.path)) + '"' +
          ' controls playsinline preload="auto"></video>';
      }
      if (isImageFile(file)) {
        return '<img id="' + id + '" class="compare-media" src="' + escapeAttr(API.streamUrl(file.path)) + '"' +
          ' alt="' + escapeAttr(file.name) + '" draggable="false">';
      }
      return '<div class="compare-unsupported">' +
        '<div class="icon">' + extIcon(file.name, file.isDir) + '</div>' +
        '<div>No preview for this file type</div>' +
      '</div>';
    }

    function paneHtml(side) {
      var file = fileFor(side);
      var scoreBtns = CMP_SCORE_STEPS.map(function(step) {
        return '<button class="btn btn-icon score-btn" data-act="score" data-side="' + side + '"' +
          ' data-score="' + step + '">' + (step > 0 ? '+' + step : step) + '</button>';
      }).join('');
      var audioBtn = isVideoFile(file)
        ? '<button class="btn btn-icon cmp-audio" data-act="audio" data-side="' + side + '">&#x1F507;</button>'
        : '';
      return '<div class="compare-side" data-side="' + side + '">' +
        '<div class="compare-stage">' +
          mediaHtml(side, file) +
          '<span class="compare-label">' + (side === 'left' ? 'Left' : 'Right') +
            (file.path === anchorPath ? ' \u00B7 in player' : '') +
          '</span>' +
        '</div>' +
        '<div class="compare-meta">' +
          '<div class="compare-name" id="cmp-name-' + side + '"></div>' +
          '<div class="compare-actions">' +
            '<span id="cmp-score-' + side + '">' + scoreMarkup(file) + '</span>' +
            '<span class="score-adjust">' + scoreBtns + '</span>' +
            '<div class="spacer"></div>' +
            audioBtn +
            '<button class="btn btn-danger" data-act="delete" data-side="' + side + '">Delete</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }

    function setupStats(side) {
      var file = fileFor(side);
      var nameEl = overlay.querySelector('#cmp-name-' + side);
      if (!nameEl) return;
      var base = formatSize(file.size);

      function paint(stats) {
        nameEl.innerHTML = '<span class="cmp-filename">' + escapeHtml(file.name) + '</span>' +
          '<span class="compare-stats">' + escapeHtml(parentDirOf(file.path)) + '</span>' +
          '<span class="compare-stats">' + stats + '</span>';
      }
      paint(base);

      var el = mediaEl(side);
      if (!el) return;
      if (isVideoFile(file)) {
        var fillVideo = function() {
          if (!el.videoWidth) return;
          var stats = base + CMP_SEP + el.videoWidth + 'x' + el.videoHeight;
          if (el.duration > 0) stats += CMP_SEP + Math.round(file.size * 8 / el.duration / 1000) + 'kbps';
          paint(stats);
          estimateFps(el, function(fps) {
            if (fps) paint(stats + CMP_SEP + fps + 'fps');
          });
        };
        if (el.readyState >= 1) fillVideo();
        else el.addEventListener('loadedmetadata', fillVideo, { once: true });
      } else if (isImageFile(file)) {
        var fillImage = function() {
          if (el.naturalWidth) paint(base + CMP_SEP + el.naturalWidth + 'x' + el.naturalHeight);
        };
        if (el.complete) fillImage();
        else el.addEventListener('load', fillImage, { once: true });
      }
    }

    function render() {
      releaseMedia();
      overlay.innerHTML = headerHtml() +
        '<div class="compare-body">' +
          paneHtml('left') +
          '<div class="compare-vs">VS</div>' +
          paneHtml('right') +
        '</div>';
      setupStats('left');
      setupStats('right');
      applySyncState();
      wireSync();
      applyAudio();
      startPlayback();
    }

    /* ---------- lifecycle ---------- */

    function close() {
      if (closed) return;
      closed = true;
      suspendKeys();
      releaseMedia();
      overlay.remove();
      if (opts.onClose) opts.onClose({ ratingsChanged: ratingsChanged });
    }

    var keyHandler = function(e) {
      var tag = e.target ? e.target.tagName : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') { close(); return; }
      if (e.key === ' ') { e.preventDefault(); togglePlayBoth(); return; }
      if (e.key === 's' || e.key === 'S') { if (bothVideo()) toggleSync(); return; }
      if (e.key === 'r' || e.key === 'R') { restartBoth(); return; }
      if (e.key === 'x' || e.key === 'X') { swapSides(); }
    };

    function suspendKeys() { document.removeEventListener('keydown', keyHandler); }
    function resumeKeys() {
      document.removeEventListener('keydown', keyHandler);
      if (!closed) document.addEventListener('keydown', keyHandler);
    }

    overlay.addEventListener('click', function(e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn || !overlay.contains(btn)) return;
      var side = btn.dataset.side;
      switch (btn.dataset.act) {
        case 'close': close(); break;
        case 'sync': toggleSync(); break;
        case 'restart': restartBoth(); break;
        case 'swap': swapSides(); break;
        case 'change': requestChange(); break;
        case 'audio': setAudioSide(side); break;
        case 'score': adjustScore(side, parseInt(btn.dataset.score, 10)); break;
        case 'delete': deleteSide(side); break;
      }
    });

    resumeKeys();
    render();
  },
};
