/* 사진 EXIF·GPS 위치 정보 확인 및 삭제기 — 화면(DOM) 코드.
   calc.js(ExifCore)의 순수 파싱·제거·재검사 로직을 불러 씁니다.
   서버 전송·외부 라이브러리·쿠키·localStorage 없음. */
(function () {
  'use strict';

  var C = window.ExifCore;
  var $ = function (id) { return document.getElementById(id); };
  var state = {
    file: null, bytes: null, parsed: null,
    outBytes: null, outName: '', outMime: '', previewUrl: '',
    busy: false
  };
  var el = {};
  var toastTimer = null;
  var HEIC_MSG = 'HEIC/HEIF 파일은 현재 지원하지 않습니다. 아이폰 설정 → 카메라 → 포맷 → 높은 호환성(JPEG)으로 변경해 JPEG로 저장한 뒤 다시 올려 주세요.';
  var HEIC_TOAST = 'HEIC/HEIF 파일은 현재 지원하지 않습니다. 아이폰 설정 → 카메라 → 포맷 → 높은 호환성(JPEG)으로 변경해 주세요.';

  function make(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }
  function showToast(msg, isErr) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.classList.toggle('err', !!isErr);
    el.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 3200);
  }
  function setStatus(msg, isErr) {
    if (!el.statusMsg) return;
    el.statusMsg.textContent = msg;
    el.statusMsg.classList.toggle('warn-hint', !!isErr);
  }

  /* 아이폰 HEIC/HEIF 파일은 확장자·MIME으로 먼저 판별해 미지원 안내를 보여 준다 */
  function isHeicFile(file) {
    var name = String((file && file.name) || '').toLowerCase();
    var type = String((file && file.type) || '').toLowerCase();
    if (/\.(heic|heif)$/.test(name)) return true;
    return type === 'image/heic' || type === 'image/heif' ||
      type === 'image/heic-sequence' || type === 'image/heif-sequence';
  }

  function showHeicUnsupported() {
    state.bytes = null; state.parsed = null;
    el.fileSummary.hidden = true; el.parseSection.hidden = true;
    el.orientationNotice.hidden = true;
    el.cleanBtn.disabled = true;
    el.resetBtn.hidden = false;
    setStatus(HEIC_MSG, true);
    showToast(HEIC_TOAST, true);
  }

  function readFileBytes(file) {
    if (file && typeof file.arrayBuffer === 'function') {
      return file.arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
    }
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(new Uint8Array(fr.result)); };
      fr.onerror = function () { reject(new Error('파일을 읽지 못했습니다.')); };
      fr.readAsArrayBuffer(file);
    });
  }

  function tableFor(rows) {
    var t = make('table', 'meta-table');
    var tb = make('tbody');
    for (var i = 0; i < rows.length; i++) {
      var tr = make('tr');
      tr.appendChild(make('th', null, rows[i][0]));
      tr.appendChild(make('td', null, rows[i][1]));
      tb.appendChild(tr);
    }
    t.appendChild(tb);
    return t;
  }

  /* ── PNG 압축 텍스트 해제 (DecompressionStream 지원 시) ───────── */
  function inflateBytes(u8) {
    if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined') {
      return Promise.resolve(null);
    }
    try {
      var ds = new DecompressionStream('deflate');
      var stream = new Blob([u8]).stream().pipeThrough(ds);
      return new Response(stream).arrayBuffer().then(function (buf) {
        return new TextDecoder('utf-8').decode(buf);
      }).catch(function () { return null; });
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  /* ── 파싱 결과 렌더링 ─────────────────────────────────────────── */
  function renderParsed(p) {
    /* 요약 칩 */
    clear(el.summaryChips);
    if (p.categories && p.categories.length) {
      for (var i = 0; i < p.categories.length; i++) {
        el.summaryChips.appendChild(make('span', 'chip is-active', p.categories[i]));
      }
    } else {
      el.summaryChips.appendChild(make('span', 'chip', '메타데이터 없음'));
    }
    el.parseNote.textContent = '메타데이터 청크 ' + p.metadataCount + '건 · EXIF 항목 ' + p.exifFieldCount + '개';

    /* Orientation 안내 */
    var o = p.exif && p.exif.orientation;
    if (o >= 2 && o <= 8) {
      el.orientationNotice.hidden = false;
      el.orientationText.textContent = '이 사진에는 회전 정보(Orientation = ' + o + ' · ' +
        C.orientationLabel(o) + ')가 들어 있습니다. 메타데이터만 지우면 뷰어에 따라 사진이 눕거나 뒤집혀 보일 수 있습니다.';
      el.orientFix.checked = false;
    } else {
      el.orientationNotice.hidden = true;
      el.orientFix.checked = false;
    }

    /* 카메라·촬영 정보 */
    clear(el.cameraRows);
    var camTable = el.cameraRows.parentNode;
    var camFields = (p.exif.fields || []).filter(function (f) { return f.group === 'camera' || f.group === 'shooting'; });
    if (camFields.length) {
      for (var c = 0; c < camFields.length; c++) {
        var tr = make('tr');
        tr.appendChild(make('th', null, camFields[c].label));
        tr.appendChild(make('td', null, camFields[c].value));
        el.cameraRows.appendChild(tr);
      }
      camTable.style.display = '';
      el.cameraEmpty.hidden = true;
    } else {
      camTable.style.display = 'none';
      el.cameraEmpty.hidden = false;
    }

    /* GPS 위치 정보 */
    clear(el.gpsBody);
    var g = p.exif && p.exif.gps;
    var gpsFields = (p.exif.fields || []).filter(function (f) { return f.group === 'gps'; });
    if (g && g.lat != null && g.lon != null) {
      var coords = make('div', 'gps-coords');
      var latRef = g.latRef || (g.lat < 0 ? 'S' : 'N');
      var lonRef = g.lonRef || (g.lon < 0 ? 'W' : 'E');
      var b1 = make('div', 'gps-coord');
      b1.appendChild(make('span', null, '위도 (Latitude)'));
      b1.appendChild(make('strong', null, Math.abs(g.lat).toFixed(6) + '° ' + latRef));
      if (g.latDms) b1.appendChild(make('span', 'gps-dms', g.latDms));
      var b2 = make('div', 'gps-coord');
      b2.appendChild(make('span', null, '경도 (Longitude)'));
      b2.appendChild(make('strong', null, Math.abs(g.lon).toFixed(6) + '° ' + lonRef));
      if (g.lonDms) b2.appendChild(make('span', 'gps-dms', g.lonDms));
      coords.appendChild(b1);
      coords.appendChild(b2);
      el.gpsBody.appendChild(coords);
      var rest = gpsFields.filter(function (f) { return f.label !== '위도' && f.label !== '경도'; });
      if (rest.length) {
        el.gpsBody.appendChild(tableFor(rest.map(function (f) { return [f.label, f.value]; })));
      }
    } else if (gpsFields.length) {
      el.gpsBody.appendChild(make('p', 'gps-none', '위도·경도 좌표는 들어 있지 않지만 GPS 관련 항목이 있습니다.'));
      el.gpsBody.appendChild(tableFor(gpsFields.map(function (f) { return [f.label, f.value]; })));
    } else {
      el.gpsBody.appendChild(make('p', 'gps-none', 'GPS 위치 정보가 들어 있지 않습니다.'));
    }

    /* 기타 메타데이터 */
    clear(el.otherBody);
    var anyOther = false;

    if (p.xmp && p.xmp.present) {
      anyOther = true;
      var xb = make('div', 'other-block');
      xb.appendChild(make('h5', null, 'XMP'));
      if (p.xmp.summary && p.xmp.summary.length) {
        xb.appendChild(tableFor(p.xmp.summary.map(function (s) { return [s.label, s.value]; })));
      } else {
        xb.appendChild(make('p', 'empty-line', '추출한 요약 항목은 없고 XMP 데이터 ' + p.xmp.length + '자가 들어 있습니다.'));
      }
      if (p.xmp.text) {
        var det = make('details', 'xmp-details');
        det.appendChild(make('summary', null, 'XMP 원본 보기 (' + p.xmp.text.length + '자)'));
        var pre = make('pre', 'xmp-pre', p.xmp.text.length > 6000 ? p.xmp.text.slice(0, 6000) + '\n…' : p.xmp.text);
        det.appendChild(pre);
        xb.appendChild(det);
      }
      el.otherBody.appendChild(xb);
    }

    if (p.iptc && p.iptc.present) {
      anyOther = true;
      var ib = make('div', 'other-block');
      ib.appendChild(make('h5', null, 'IPTC (APP13)'));
      if (p.iptc.items && p.iptc.items.length) {
        ib.appendChild(tableFor(p.iptc.items.map(function (it) { return [it.label, it.value]; })));
      } else {
        ib.appendChild(make('p', 'empty-line', 'APP13(IPTC/Photoshop) 블록은 있지만 표시할 IPTC 항목은 없습니다.'));
      }
      el.otherBody.appendChild(ib);
    }

    if (p.comments && p.comments.length) {
      anyOther = true;
      var cb = make('div', 'other-block');
      cb.appendChild(make('h5', null, 'JPEG 주석 (COM) ' + p.comments.length + '개'));
      var cul = make('ul', 'meta-list');
      for (var ci = 0; ci < p.comments.length; ci++) cul.appendChild(make('li', null, p.comments[ci]));
      cb.appendChild(cul);
      el.otherBody.appendChild(cb);
    }

    if (p.pngText && p.pngText.length) {
      anyOther = true;
      var pb = make('div', 'other-block');
      pb.appendChild(make('h5', null, 'PNG 텍스트 청크 ' + p.pngText.length + '개'));
      var pul = make('ul', 'meta-list');
      var pending = [];
      for (var pi = 0; pi < p.pngText.length; pi++) {
        var it = p.pngText[pi];
        var li = make('li');
        li.appendChild(make('strong', null, it.keyword || '(키워드 없음)'));
        li.appendChild(document.createTextNode(' (' + it.type + ') '));
        var span = make('span', null, it.text != null ? it.text : (it.compressed ? '압축된 텍스트 — 해제 중…' : ''));
        li.appendChild(span);
        pul.appendChild(li);
        if (it.compressed && it.dataStart > 0 && it.dataEnd > it.dataStart) {
          pending.push({ item: it, span: span });
        }
      }
      pb.appendChild(pul);
      el.otherBody.appendChild(pb);
      for (var q = 0; q < pending.length; q++) {
        (function (job, bytes) {
          if (!bytes) { job.span.textContent = '압축된 텍스트 (해제 미지원 브라우저)'; return; }
          inflateBytes(bytes).then(function (txt) {
            job.span.textContent = txt != null ? txt : '압축된 텍스트 (해제 실패 · ' + job.item.bytes + 'B)';
          });
        })(pending[q], state.bytes ? state.bytes.subarray(pending[q].item.dataStart, pending[q].item.dataEnd) : null);
      }
    }

    if (p.time && p.time.present) {
      anyOther = true;
      var tb2 = make('div', 'other-block');
      tb2.appendChild(make('h5', null, 'PNG 수정 시각 (tIME)'));
      tb2.appendChild(tableFor([['기록된 시각', p.time.raw]]));
      el.otherBody.appendChild(tb2);
    }

    if (!anyOther) {
      el.otherBody.appendChild(make('p', 'empty-line', 'XMP·IPTC·주석·PNG 텍스트·tIME 메타데이터가 없습니다.'));
    }

    el.parseSection.hidden = false;
  }

  /* ── 파일 처리 ───────────────────────────────────────────────── */
  function resetOutput() {
    state.outBytes = null; state.outName = ''; state.outMime = '';
    el.outputSection.hidden = true;
    el.downloadBtn.disabled = true;
    el.recheckBadge.hidden = true;
    el.recheckBox.classList.remove('is-clean');
    clear(el.removedList);
  }

  function handleFile(file) {
    if (!file) return;
    if (state.busy) return;
    resetOutput();
    state.file = file; state.bytes = null; state.parsed = null;
    el.fileSummary.hidden = true; el.parseSection.hidden = true;
    el.cleanBtn.disabled = true;
    if (isHeicFile(file)) {
      showHeicUnsupported();
      return;
    }
    setStatus('사진을 읽는 중입니다…', false);

    readFileBytes(file).then(function (bytes) {
      var parsed = C.parseImage(bytes);
      if (!parsed.ok) {
        if (parsed.isHeic || (C.isHeic && C.isHeic(bytes))) {
          showHeicUnsupported();
          return;
        }
        setStatus(parsed.error || '사진을 읽을 수 없습니다.', true);
        el.resetBtn.hidden = false;
        showToast('지원하지 않는 파일 형식입니다. JPEG, PNG, WebP 이미지를 선택하세요.', true);
        return;
      }
      state.bytes = bytes;
      state.parsed = parsed;

      if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
      state.previewUrl = URL.createObjectURL(file);
      el.previewImg.src = state.previewUrl;
      el.previewImg.alt = (file.name || '선택한 사진') + ' 미리보기';

      el.fileSummary.hidden = false;
      el.fileName.textContent = file.name || '(이름 없음)';
      var parts = [parsed.formatLabel];
      if (parsed.width && parsed.height) parts.push(parsed.width + ' × ' + parsed.height + 'px');
      parts.push(C.formatBytes(bytes.length));
      el.fileMeta.textContent = parts.join(' · ');

      renderParsed(parsed);
      el.resetBtn.hidden = false;

      if (!parsed.hasMetadata) {
        el.cleanBtn.disabled = true;
        setStatus('이 사진에서 삭제할 메타데이터를 찾지 못했습니다. 스크린샷이라면 정상입니다.', false);
      } else {
        el.cleanBtn.disabled = false;
        setStatus('메타데이터 청크 ' + parsed.metadataCount + '건을 찾았습니다. 내용을 확인한 뒤 삭제를 누르세요.', false);
      }
    }).catch(function () {
      setStatus('파일을 읽지 못했습니다. 다시 시도해 주세요.', true);
      showToast('파일을 읽지 못했습니다.', true);
    });
  }

  function resetAll() {
    if (state.previewUrl) { URL.revokeObjectURL(state.previewUrl); state.previewUrl = ''; }
    state.file = null; state.bytes = null; state.parsed = null; state.busy = false;
    resetOutput();
    el.fileInput.value = '';
    el.previewImg.removeAttribute('src');
    el.fileSummary.hidden = true;
    el.parseSection.hidden = true;
    el.orientationNotice.hidden = true;
    el.cleanBtn.disabled = true;
    el.resetBtn.hidden = true;
    clear(el.cameraRows); clear(el.summaryChips); clear(el.gpsBody); clear(el.otherBody);
    el.parseNote.textContent = '';
    el.sizeCompare.textContent = '';
    el.recheckSummary.textContent = '';
    el.recheckDetail.textContent = '';
    el.outputHint.textContent = '';
    setStatus('아직 선택한 사진이 없습니다.', false);
  }

  /* ── 캔버스 방향 보정 (선택) ───────────────────────────────────── */
  function loadBitmapRaw(file) {
    return new Promise(function (resolve, reject) {
      if (typeof createImageBitmap === 'function') {
        var p = null;
        try { p = createImageBitmap(file, { imageOrientation: 'none' }); } catch (e) { p = null; }
        if (p && typeof p.then === 'function') {
          p.then(function (bmp) {
            resolve({ source: bmp, width: bmp.width, height: bmp.height, close: function () { if (bmp.close) bmp.close(); } });
          }, function () {
            createImageBitmap(file).then(function (bmp) {
              resolve({ source: bmp, width: bmp.width, height: bmp.height, close: function () { if (bmp.close) bmp.close(); } });
            }, function () { fallbackImg(file).then(resolve, reject); });
          });
          return;
        }
      }
      fallbackImg(file).then(resolve, reject);
    });
  }

  function fallbackImg(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.style.imageOrientation = 'none';
      img.onload = function () {
        resolve({
          source: img, width: img.naturalWidth, height: img.naturalHeight,
          close: function () { URL.revokeObjectURL(url); }
        });
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('사진을 디코딩하지 못했습니다.')); };
      img.src = url;
    });
  }

  function cleanWithCanvas(file, parsed, orientation) {
    return loadBitmapRaw(file).then(function (bmp) {
      var srcW = bmp.width, srcH = bmp.height;
      var rawW = parsed.width || srcW, rawH = parsed.height || srcH;
      var swap = orientation >= 5 && orientation <= 8;
      /* 브라우저가 이미 방향을 적용해 디코딩한 경우(치수가 바뀌어 있으면)는 그대로 그린다 */
      var already = swap && srcW === rawH && srcH === rawW && !(srcW === rawW && srcH === rawH);

      var outW = srcW, outH = srcH;
      if (swap && !already) { outW = srcH; outH = srcW; }

      var canvas = document.createElement('canvas');
      canvas.width = outW; canvas.height = outH;
      var ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('캔버스를 만들 수 없습니다.');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      if (already) {
        ctx.drawImage(bmp.source, 0, 0);
      } else {
        var w = srcW, h = srcH, m;
        switch (orientation) {
          case 2: m = [-1, 0, 0, 1, w, 0]; break;
          case 3: m = [-1, 0, 0, -1, w, h]; break;
          case 4: m = [1, 0, 0, -1, 0, h]; break;
          case 5: m = [0, 1, 1, 0, 0, 0]; break;
          case 6: m = [0, 1, -1, 0, h, 0]; break;
          case 7: m = [0, -1, -1, 0, h, w]; break;
          case 8: m = [0, -1, 1, 0, 0, w]; break;
          default: m = [1, 0, 0, 1, 0, 0];
        }
        ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
        ctx.drawImage(bmp.source, 0, 0);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      if (bmp.close) { try { bmp.close(); } catch (e) { /* ignore */ } }

      return new Promise(function (resolve, reject) {
        canvas.toBlob(function (blob) {
          if (!blob) { reject(new Error('이미지를 저장 형식으로 만들지 못했습니다.')); return; }
          blob.arrayBuffer().then(function (buf) { resolve(new Uint8Array(buf)); }, reject);
        }, parsed.mime, 0.92);
      });
    });
  }

  /* ── 삭제 → 재검사 → 저장 ─────────────────────────────────────── */
  function outNameFor(name, fmt) {
    var base = String(name || 'photo');
    var dot = base.lastIndexOf('.');
    if (dot > 0) base = base.slice(0, dot);
    var ext = fmt === 'jpeg' ? 'jpg' : fmt;
    return base + '-clean.' + ext;
  }

  function doClean() {
    if (state.busy || !state.parsed || !state.bytes) return;
    state.busy = true;
    el.cleanBtn.disabled = true;
    el.downloadBtn.disabled = true;
    setStatus('메타데이터를 제거하고 결과를 다시 검사하는 중입니다…', false);

    var orient = state.parsed.exif ? state.parsed.exif.orientation : null;
    var useCanvas = !!(el.orientFix && el.orientFix.checked && orient >= 2 && orient <= 8);

    var job;
    if (useCanvas) {
      job = cleanWithCanvas(state.file, state.parsed, orient).then(function (outBytes) {
        var removed = state.parsed.chunks.map(function (c) { return { label: c.label, bytes: c.bytes }; });
        return {
          bytes: outBytes, method: 'canvas', canvas: true, removed: removed,
          removedBytes: Math.max(0, state.bytes.length - outBytes.length)
        };
      });
    } else {
      job = Promise.resolve().then(function () {
        var r = C.removeMetadata(state.bytes);
        if (!r.ok) throw new Error(r.error || '메타데이터 제거에 실패했습니다.');
        return { bytes: r.bytes, method: 'lossless', canvas: false, removed: r.removed, removedBytes: r.removedBytes };
      });
    }

    job.then(function (res) {
      var re = C.recheckImage(res.bytes);
      state.outBytes = res.bytes;
      state.outMime = state.parsed.mime;
      state.outName = outNameFor(state.file ? state.file.name : 'photo', state.parsed.format);

      el.outputSection.hidden = false;
      el.sizeCompare.textContent = '원본 ' + C.formatBytes(state.bytes.length) + ' → 결과 ' +
        C.formatBytes(res.bytes.length) +
        (res.bytes.length < state.bytes.length ? ' (−' + C.formatBytes(state.bytes.length - res.bytes.length) + ')' : '');

      clear(el.removedList);
      if (res.canvas) el.removedList.appendChild(make('li', null, '회전 보정 · 캔버스 재인코딩'));
      var list = res.removed || [];
      for (var i = 0; i < list.length; i++) {
        el.removedList.appendChild(make('li', null, list[i].label + ' · ' + C.formatBytes(list[i].bytes)));
      }
      if (!list.length && !res.canvas) el.removedList.appendChild(make('li', null, '제거한 메타데이터 없음'));

      var clean = !!(re.ok && re.clean);
      el.recheckBadge.hidden = !clean;
      el.recheckBox.classList.toggle('is-clean', clean);
      el.recheckSummary.textContent = re.ok
        ? ('남은 메타데이터 청크 ' + re.metadataCount + '건 · 남은 EXIF 항목 ' + re.exifFieldCount + '개')
        : '재검사하지 못했습니다.';
      if (clean) {
        el.recheckDetail.textContent = '출력 파일을 방금 다시 파싱했습니다. 이 툴이 읽는 항목 기준으로 남은 EXIF·메타데이터가 0건입니다 — 이 파일을 저장해도 안전합니다. 포맷 필수 헤더(JFIF·IHDR 등)와 이미지 데이터는 그대로 유지됩니다.' +
          (res.canvas ? ' 회전 보정으로 재인코딩한 파일에도 EXIF는 새로 생기지 않습니다.' : '');
      } else {
        el.recheckDetail.textContent = '재검사에서 ' + (re.remaining && re.remaining.length ? re.remaining.join(', ') : '알 수 없는 항목') +
          ' 이(가) 남아 있어 저장을 막았습니다. 사용 중인 브라우저와 파일을 알려 주세요.';
      }
      el.downloadBtn.disabled = !(clean && res.bytes.length > 0);
      el.outputHint.textContent = res.canvas
        ? '회전 보정 저장은 캔버스로 다시 그려 재인코딩합니다(JPEG 품질 0.92). 체크를 끄면 무손실 삭제입니다. 저장 파일 이름: ' + state.outName
        : '무손실 삭제: 이미지 데이터(픽셀)는 그대로이고 메타데이터 청크만 빠졌습니다. 저장 파일 이름: ' + state.outName;

      setStatus(clean ? '삭제 및 재검사 완료 — 남은 메타데이터 0건.' : '재검사에서 남은 항목이 있습니다.', !clean);
      state.busy = false;
      el.cleanBtn.disabled = false;
      if (el.outputSection.scrollIntoView) {
        try { el.outputSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) { /* ignore */ }
      }
    }).catch(function (err) {
      state.busy = false;
      el.cleanBtn.disabled = false;
      setStatus(err && err.message ? err.message : '처리에 실패했습니다.', true);
      showToast('처리에 실패했습니다.', true);
    });
  }

  function doDownload() {
    if (!state.outBytes || !state.outBytes.length) return;
    var blob = new Blob([state.outBytes], { type: state.outMime || 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = state.outName || 'photo-clean.jpg';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    showToast(a.download + ' 저장을 시작했습니다.');
  }

  /* ── 초기화 ───────────────────────────────────────────────────── */
  function init() {
    el = {
      dropZone: $('dropZone'), fileInput: $('fileInput'), statusMsg: $('statusMsg'),
      fileSummary: $('fileSummary'), previewImg: $('previewImg'), fileName: $('fileName'),
      fileMeta: $('fileMeta'), summaryChips: $('summaryChips'),
      parseSection: $('parseSection'), parseNote: $('parseNote'),
      orientationNotice: $('orientationNotice'), orientationText: $('orientationText'), orientFix: $('orientFix'),
      cameraCard: $('cameraCard'), cameraRows: $('cameraRows'), cameraEmpty: $('cameraEmpty'),
      gpsCard: $('gpsCard'), gpsBody: $('gpsBody'),
      otherCard: $('otherCard'), otherBody: $('otherBody'),
      cleanBtn: $('cleanBtn'), resetBtn: $('resetBtn'),
      outputSection: $('outputSection'), sizeCompare: $('sizeCompare'), removedList: $('removedList'),
      recheckBox: $('recheckBox'), recheckBadge: $('recheckBadge'), recheckSummary: $('recheckSummary'),
      recheckDetail: $('recheckDetail'), downloadBtn: $('downloadBtn'), outputHint: $('outputHint'),
      toast: $('toast'), year: $('year'), themeToggle: $('themeToggle')
    };

    if (el.year) el.year.textContent = String(new Date().getFullYear());
    if (!C) {
      setStatus('스크립트를 불러오지 못했습니다. 페이지를 새로 고쳐 주세요.', true);
      return;
    }

    if (el.dropZone && el.fileInput) {
      el.dropZone.addEventListener('click', function () { el.fileInput.click(); });
      el.dropZone.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.fileInput.click(); }
      });
      el.fileInput.addEventListener('change', function () {
        if (el.fileInput.files && el.fileInput.files.length) handleFile(el.fileInput.files[0]);
      });
      ['dragenter', 'dragover'].forEach(function (evt) {
        el.dropZone.addEventListener(evt, function (e) {
          e.preventDefault(); e.stopPropagation();
          el.dropZone.classList.add('is-drag');
        });
      });
      ['dragleave', 'dragend'].forEach(function (evt) {
        el.dropZone.addEventListener(evt, function (e) {
          e.preventDefault(); e.stopPropagation();
          el.dropZone.classList.remove('is-drag');
        });
      });
      el.dropZone.addEventListener('drop', function (e) {
        e.preventDefault(); e.stopPropagation();
        el.dropZone.classList.remove('is-drag');
        var dt = e.dataTransfer;
        if (dt && dt.files && dt.files.length) {
          if (dt.files.length > 1) showToast('첫 번째 사진 한 장만 처리합니다. (한 장씩 지원)');
          handleFile(dt.files[0]);
        }
      });
    }
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });

    if (el.cleanBtn) el.cleanBtn.addEventListener('click', doClean);
    if (el.downloadBtn) el.downloadBtn.addEventListener('click', doDownload);
    if (el.resetBtn) {
      el.resetBtn.addEventListener('click', function () {
        resetAll();
        if (el.fileInput) el.fileInput.click();
      });
    }

    if (el.themeToggle) {
      el.themeToggle.addEventListener('click', function () {
        var root = document.documentElement;
        var dark = root.getAttribute('data-theme') === 'dark';
        if (!root.getAttribute('data-theme')) {
          dark = typeof window !== 'undefined' && window.matchMedia &&
            window.matchMedia('(prefers-color-scheme: dark)').matches;
        }
        root.setAttribute('data-theme', dark ? 'light' : 'dark');
        el.themeToggle.setAttribute('aria-label', (dark ? '라이트' : '다크') + ' 테마로 전환');
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
