/* 사진 EXIF·GPS 위치 정보 확인 및 삭제기 — 순수 바이너리 파싱·제거·재검사 로직 (DOM 의존 0).
   브라우저에서는 <script src="calc.js"> 로 먼저 불러 `ExifCore` 전역을 만들고,
   Node 에서는 require('./calc.js') 로 그대로 테스트한다(외부 의존성 없음).

   지원 형식: JPEG · PNG · WebP (1장씩)
   - 확인(파싱): JPEG APP1 Exif(TIFF IFD0/ExifIFD/GPS IFD)·APP1 XMP·APP13 IPTC·COM 주석,
                 PNG eXIf·tEXt·iTXt·zTXt·tIME, WebP EXIF·XMP 청크
   - 제거(무손실): 픽셀 재인코딩 없이 메타데이터 청크만 제거.
                 WebP는 RIFF 파일 크기와 VP8X 플래그(EXIF 0x08 · XMP 0x04)를 정확히 갱신.
   - 재검사: 제거된 바이트를 다시 parseImage() 로 파싱해 남은 EXIF·메타데이터 건수를 센다.
   서버 전송·외부 라이브러리·쿠키·localStorage 없음. */
var ExifCore = (function () {
  'use strict';

  var EXIF_SIG = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; /* "Exif\0\0" */
  var XMP_SIG = strCodes('http://ns.adobe.com/xap/1.0/\0');
  var XMP_EXT_SIG = strCodes('http://ns.adobe.com/xmp/extension/\0');
  var PNG_SIG = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
  var PHOTOSHOP_SIG = strCodes('Photoshop 3.0\0');

  /* PNG에서 제거하는 메타데이터 청크 */
  var PNG_META_TYPES = { eXIf: 'eXIf (EXIF)', tEXt: 'tEXt (텍스트)', iTXt: 'iTXt (국제 텍스트)',
    zTXt: 'zTXt (압축 텍스트)', tIME: 'tIME (수정 시각)' };
  /* WebP에서 제거하는 메타데이터 청크 */
  var WEBP_META_TYPES = { 'EXIF': 'EXIF', 'XMP ': 'XMP' };
  /* WebP VP8X 플래그: EXIF 메타데이터 = bit 3 (0x08), XMP 메타데이터 = bit 2 (0x04) */
  var VP8X_EXIF = 0x08;
  var VP8X_XMP = 0x04;
  /* 아이폰 기본 사진 형식 HEIC/HEIF 미지원 안내 */
  var HEIC_MESSAGE = 'HEIC/HEIF 파일은 현재 지원하지 않습니다. 아이폰 설정 → 카메라 → 포맷 → 높은 호환성(JPEG)으로 변경해 JPEG로 저장한 뒤 다시 올려 주세요.';
  var HEIF_BRANDS = { heic: 1, heix: 1, hevc: 1, hevx: 1, heim: 1, heis: 1, hevm: 1, hevs: 1, mif1: 1, msf1: 1 };

  var IFD0_TAGS = {
    0x010E: ['ImageDescription', '이미지 설명', 'other'],
    0x010F: ['Make', '제조사', 'camera'],
    0x0110: ['Model', '모델', 'camera'],
    0x0112: ['Orientation', '방향(Orientation)', 'camera'],
    0x0131: ['Software', '소프트웨어', 'camera'],
    0x0132: ['DateTime', '수정 일시', 'camera'],
    0x013B: ['Artist', '작성자', 'other'],
    0x8298: ['Copyright', '저작권', 'other']
  };
  var EXIF_TAGS = {
    0x829A: ['ExposureTime', '노출 시간', 'shooting'],
    0x829D: ['FNumber', '조리개 값', 'shooting'],
    0x8827: ['ISOSpeedRatings', 'ISO 감도', 'shooting'],
    0x9003: ['DateTimeOriginal', '촬영 일시', 'shooting'],
    0x9004: ['DateTimeDigitized', '디지털화 일시', 'shooting'],
    0x9010: ['OffsetTime', '시간대(수정)', 'shooting'],
    0x9011: ['OffsetTimeOriginal', '시간대(촬영)', 'shooting'],
    0x9204: ['ExposureBiasValue', '노출 보정', 'shooting'],
    0x9207: ['MeteringMode', '측광 방식', 'shooting'],
    0x9209: ['Flash', '플래시', 'shooting'],
    0x920A: ['FocalLength', '초점 거리', 'shooting'],
    0xA002: ['PixelXDimension', '가로 픽셀', 'shooting'],
    0xA003: ['PixelYDimension', '세로 픽셀', 'shooting'],
    0xA406: ['SceneCaptureType', '장면 유형', 'shooting'],
    0xA433: ['LensMake', '렌즈 제조사', 'camera'],
    0xA434: ['LensModel', '렌즈 모델', 'camera']
  };
  var ORIENTATION_LABELS = {
    1: '정상 (회전 없음)',
    2: '좌우 반전',
    3: '180° 회전',
    4: '상하 반전',
    5: '좌우 반전 + 270° 시계 방향 회전',
    6: '시계 방향 90° 회전',
    7: '좌우 반전 + 90° 시계 방향 회전',
    8: '시계 반대 방향 90° 회전 (270° 시계 방향)'
  };
  var METERING_LABELS = {
    0: '알 수 없음', 1: '평균', 2: '중앙 중점', 3: '스팟', 4: '멀티 스팟',
    5: '패턴', 6: '부분', 255: '기타'
  };
  var SCENE_LABELS = { 0: '표준', 1: '인물', 2: '풍경', 3: '야경', 4: '야경 인물', 5: '스포츠' };
  var IPTC_LABELS = {
    '2:5': '제목', '2:15': '분류', '2:20': '보충 분류', '2:25': '키워드',
    '2:55': '생성일', '2:60': '생성 시각', '2:80': '작성자', '2:85': '작성자 직함',
    '2:90': '도시', '2:101': '국가', '2:105': '헤드라인', '2:110': '제공',
    '2:115': '출처', '2:116': '저작권', '2:120': '설명'
  };
  var TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

  /* ── 바이트 유틸 ───────────────────────────────────────────── */
  function strCodes(s) {
    var out = [];
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }
  function u16be(b, i) { return ((b[i] << 8) | b[i + 1]) >>> 0; }
  function u16le(b, i) { return ((b[i + 1] << 8) | b[i]) >>> 0; }
  function u24le(b, i) { return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) >>> 0; }
  function u32be(b, i) { return (((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0); }
  function u32le(b, i) { return ((b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0); }
  function ascii(b, s, e) {
    var out = '';
    for (var i = s; i < e && i < b.length; i++) out += String.fromCharCode(b[i]);
    return out;
  }
  function decodeLatin1(b, s, e) {
    var out = '';
    for (var i = s; i < e && i < b.length; i++) out += String.fromCharCode(b[i]);
    return out;
  }
  function decodeUtf8(b, s, e) {
    if (e <= s) return '';
    if (typeof TextDecoder !== 'undefined') {
      try { return new TextDecoder('utf-8').decode(b.subarray(s, e)); } catch (err) { /* fallthrough */ }
    }
    var out = '', i = s;
    while (i < e) {
      var c = b[i++];
      if (c < 0x80) out += String.fromCharCode(c);
      else if (c >= 0xC0 && c < 0xE0 && i < e) out += String.fromCharCode(((c & 0x1F) << 6) | (b[i++] & 0x3F));
      else if (c >= 0xE0 && c < 0xF0 && i + 1 < e) out += String.fromCharCode(((c & 0x0F) << 12) | ((b[i++] & 0x3F) << 6) | (b[i++] & 0x3F));
      else if (c >= 0xF0 && i + 2 < e) {
        var cp = ((c & 0x07) << 18) | ((b[i++] & 0x3F) << 12) | ((b[i++] & 0x3F) << 6) | (b[i++] & 0x3F);
        cp -= 0x10000;
        out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
      } else out += '\uFFFD';
    }
    return out;
  }
  function decodeTextSmart(b, s, e) {
    var t = decodeUtf8(b, s, e);
    if (t.indexOf('\uFFFD') >= 0) t = decodeLatin1(b, s, e);
    return t;
  }
  function startsWith(b, at, len, sig) {
    if (len < sig.length || at < 0 || at + sig.length > b.length) return false;
    for (var i = 0; i < sig.length; i++) if (b[at + i] !== sig[i]) return false;
    return true;
  }
  function findZero(b, s, e) {
    for (var i = s; i < e && i < b.length; i++) if (b[i] === 0) return i;
    return e;
  }
  function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input && input.buffer instanceof ArrayBuffer) return new Uint8Array(input.buffer, input.byteOffset || 0, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (input && typeof input.length === 'number') return Uint8Array.from(input);
    return new Uint8Array(0);
  }
  function concatParts(parts, totalLen) {
    var out = new Uint8Array(totalLen), off = 0;
    for (var i = 0; i < parts.length; i++) {
      out.set(parts[i], off);
      off += parts[i].length;
    }
    return out;
  }

  /* ── 표시용 포매터 ─────────────────────────────────────────── */
  function formatBytes(n) {
    var v = Number(n) || 0;
    if (v < 1024) return v + ' B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
    return (v / 1024 / 1024).toFixed(2) + ' MB';
  }
  function orientationLabel(n) {
    var v = Number(n);
    return ORIENTATION_LABELS[v] || null;
  }
  function prettyDateTime(s) {
    if (!s) return '';
    var t = String(s).trim();
    return t.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3');
  }
  function rat(v) {
    if (!v || !v.length) return 0;
    var d = v[1] === undefined ? 1 : v[1];
    return d ? v[0] / d : 0;
  }
  function trimNum(x, digits) {
    var p = Math.pow(10, digits === undefined ? 2 : digits);
    var r = Math.round(x * p) / p;
    return String(r);
  }
  function gpsToDecimal(rationals, ref) {
    if (!rationals || rationals.length < 2) return null;
    var d = rat(rationals[0]), m = rat(rationals[1]), s = rationals.length > 2 ? rat(rationals[2]) : 0;
    var val = d + m / 60 + s / 3600;
    var r = ref ? String(ref).toUpperCase().charAt(0) : '';
    if (r === 'S' || r === 'W') val = -Math.abs(val);
    return val;
  }
  function dmsString(rationals, ref) {
    if (!rationals || rationals.length < 2) return '';
    var d = rat(rationals[0]), m = rat(rationals[1]), s = rationals.length > 2 ? rat(rationals[2]) : 0;
    return trimNum(d, 0) + '° ' + trimNum(m, 0) + '′ ' + trimNum(s, 2) + '″' + (ref ? ' ' + String(ref).toUpperCase().charAt(0) : '');
  }

  /* ── TIFF / EXIF 파서 ──────────────────────────────────────── */
  function readIfd(b, base, tiffLen, ifdOff, le, visited) {
    var entries = [], next = 0;
    if (!isFinite(ifdOff) || ifdOff < 8 || ifdOff + 2 > tiffLen) return { entries: entries, next: 0 };
    if (visited[ifdOff]) return { entries: entries, next: 0 };
    visited[ifdOff] = true;
    var r16 = le ? u16le : u16be;
    var r32 = le ? u32le : u32be;
    var count = r16(b, base + ifdOff);
    if (count > 512) count = 512; /* 손상된 파일 방어 */
    var p = ifdOff + 2;
    for (var i = 0; i < count; i++) {
      if (p + 12 > tiffLen) break;
      var e = base + p;
      entries.push({
        tag: r16(b, e),
        type: r16(b, e + 2),
        count: r32(b, e + 4),
        valueOffset: r32(b, e + 8),
        entryOff: e
      });
      p += 12;
    }
    if (p + 4 <= tiffLen) next = r32(b, base + p);
    return { entries: entries, next: next };
  }

  function readEntryValue(all, base, tiffLen, entry, le) {
    var ts = TYPE_SIZES[entry.type];
    if (!ts) return null;
    var total = ts * entry.count;
    if (total <= 0 || total > 65536) return null;
    var off = total <= 4 ? entry.entryOff + 8 : base + entry.valueOffset;
    var rel = off - base;
    if (rel < 0 || rel + total > tiffLen) return null;
    var r16 = le ? u16le : u16be;
    var r32 = le ? u32le : u32be;
    var i, out = [];
    if (entry.type === 2) {
      var z = off;
      var end = off + total;
      while (z < end && all[z] !== 0) z++;
      return { kind: 'ascii', text: decodeTextSmart(all, off, z) };
    }
    if (entry.type === 1 || entry.type === 7) {
      for (i = 0; i < entry.count; i++) out.push(all[off + i]);
      return { kind: 'bytes', values: out };
    }
    if (entry.type === 3) {
      for (i = 0; i < entry.count; i++) out.push(r16(all, off + i * 2));
      return { kind: 'int', values: out };
    }
    if (entry.type === 8) {
      for (i = 0; i < entry.count; i++) { var s16 = r16(all, off + i * 2); out.push(s16 >= 0x8000 ? s16 - 0x10000 : s16); }
      return { kind: 'int', values: out };
    }
    if (entry.type === 4) {
      for (i = 0; i < entry.count; i++) out.push(r32(all, off + i * 4));
      return { kind: 'int', values: out };
    }
    if (entry.type === 9) {
      for (i = 0; i < entry.count; i++) out.push(r32(all, off + i * 4) | 0);
      return { kind: 'int', values: out };
    }
    if (entry.type === 5 || entry.type === 10) {
      for (i = 0; i < entry.count; i++) {
        var n = r32(all, off + i * 8), d = r32(all, off + i * 8 + 4);
        if (entry.type === 10) { n = n | 0; d = d | 0; }
        out.push([n, d]);
      }
      return { kind: 'rational', values: out };
    }
    return null;
  }

  function formatTagText(tag, val) {
    if (!val) return null;
    if (val.kind === 'ascii') return val.text.trim();
    if (val.kind === 'rational') {
      var v0 = val.values[0];
      if (tag === 0x829A) { /* ExposureTime */
        var t = rat(v0);
        if (t > 0 && t < 1) return '1/' + Math.round(1 / t) + '초';
        return trimNum(t, 2) + '초';
      }
      if (tag === 0x829D) { /* FNumber */
        var f = rat(v0);
        return 'f/' + trimNum(f, 1);
      }
      if (tag === 0x920A) return trimNum(rat(v0), 1) + ' mm';
      if (tag === 0x9204) { /* ExposureBiasValue */
        var b = rat(v0);
        return (b > 0 ? '+' : '') + trimNum(b, 2) + ' EV';
      }
      return val.values.map(function (r) { return trimNum(rat(r), 2); }).join(', ');
    }
    if (val.kind === 'int') {
      var n0 = val.values[0];
      /* 일부 인코더(Pillow 등)는 RATIONAL 대신 SHORT 2개 [분자, 분모]로 적기도 한다 */
      if (val.values.length === 2 && (tag === 0x829A || tag === 0x829D || tag === 0x920A || tag === 0x9204)) {
        return formatTagText(tag, { kind: 'rational', values: [val.values] });
      }
      if (tag === 0x0112) {
        var lab = ORIENTATION_LABELS[n0];
        return n0 + (lab ? ' (' + lab + ')' : '');
      }
      if (tag === 0x9207) return METERING_LABELS[n0] || String(n0);
      if (tag === 0xA406) return SCENE_LABELS[n0] || String(n0);
      if (tag === 0x9209) return (n0 & 0x1) ? '발광' : '발광 안 함';
      if (tag === 0x8827) return val.values.join(', ');
      return val.values.join(', ');
    }
    if (val.kind === 'bytes') return val.values.join(' ');
    return null;
  }

  function parseTiff(all, base, tiffLen) {
    var result = { ok: false, fields: [], orientation: null, gps: null };
    if (!all || tiffLen < 8 || base < 0 || base + tiffLen > all.length) return result;
    var b0 = all[base], b1 = all[base + 1];
    var le;
    if (b0 === 0x49 && b1 === 0x49) le = true;
    else if (b0 === 0x4D && b1 === 0x4D) le = false;
    else return result;
    var r16 = le ? u16le : u16be;
    var r32 = le ? u32le : u32be;
    if (r16(all, base + 2) !== 42) return result;
    result.ok = true;

    var visited = {};
    function getIfd(off) {
      if (!off) return null;
      return readIfd(all, base, tiffLen, off, le, visited);
    }
    function valOf(entry) { return readEntryValue(all, base, tiffLen, entry, le); }

    var ifd0 = getIfd(r32(all, base + 4));
    var exifPtr = 0, gpsPtr = 0;

    function collect(ifd, map) {
      if (!ifd) return;
      for (var i = 0; i < ifd.entries.length; i++) {
        var e = ifd.entries[i];
        if (e.tag === 0x8769) {
          var pv = valOf(e);
          if (pv && pv.values && pv.values.length) exifPtr = pv.values[0];
          continue;
        }
        if (e.tag === 0x8825) {
          var gv = valOf(e);
          if (gv && gv.values && gv.values.length) gpsPtr = gv.values[0];
          continue;
        }
        var def = map[e.tag];
        if (!def) continue;
        /* 문자열형 태그(날짜 포함)는 ASCII로 강제 */
        var val = valOf(e);
        if (!val) continue;
        var text = formatTagText(e.tag, val);
        if (text == null || text === '') continue;
        if (e.tag === 0x0112 && val.kind === 'int') result.orientation = val.values[0];
        if (e.tag === 0x9003 || e.tag === 0x9004 || e.tag === 0x0132) text = prettyDateTime(text);
        result.fields.push({ group: def[2], tag: e.tag, name: def[0], label: def[1], value: text });
      }
    }
    collect(ifd0, IFD0_TAGS);
    collect(getIfd(exifPtr), EXIF_TAGS);

    var gpsIfd = getIfd(gpsPtr);
    if (gpsIfd) {
      var ge = {};
      for (var gi = 0; gi < gpsIfd.entries.length; gi++) {
        var gent = gpsIfd.entries[gi];
        ge[gent.tag] = valOf(gent);
      }
      var g = { lat: null, lon: null, latRef: '', lonRef: '', altitude: null, altitudeRef: null,
        dateStamp: '', timeStamp: '', mapDatum: '', latDms: '', lonDms: '' };
      if (ge[1] && ge[1].kind === 'ascii') g.latRef = ge[1].text.trim().toUpperCase().charAt(0);
      if (ge[3] && ge[3].kind === 'ascii') g.lonRef = ge[3].text.trim().toUpperCase().charAt(0);
      if (ge[2] && ge[2].kind === 'rational') {
        g.lat = gpsToDecimal(ge[2].values, g.latRef || 'N');
        g.latDms = dmsString(ge[2].values, g.latRef || 'N');
      }
      if (ge[4] && ge[4].kind === 'rational') {
        g.lon = gpsToDecimal(ge[4].values, g.lonRef || 'E');
        g.lonDms = dmsString(ge[4].values, g.lonRef || 'E');
      }
      if (ge[5] && ge[5].values && ge[5].values.length) g.altitudeRef = ge[5].values[0];
      if (ge[6] && ge[6].kind === 'rational') g.altitude = rat(ge[6].values[0]);
      if (ge[7] && ge[7].kind === 'rational') {
        var ts = ge[7].values;
        var hh = ts[0] ? Math.floor(rat(ts[0])) : 0;
        var mm = ts[1] ? Math.floor(rat(ts[1])) : 0;
        var ss = ts[2] ? Math.round(rat(ts[2])) : 0;
        g.timeStamp = pad2(hh) + ':' + pad2(mm) + ':' + pad2(ss) + ' UTC';
      }
      if (ge[0x1D] && ge[0x1D].kind === 'ascii') g.dateStamp = prettyDateTime(ge[0x1D].text.trim());
      if (ge[0x12] && ge[0x12].kind === 'ascii') g.mapDatum = ge[0x12].text.trim();
      result.gps = g;
      if (g.lat != null && g.lon != null) {
        var latRef = g.latRef || (g.lat < 0 ? 'S' : 'N');
        var lonRef = g.lonRef || (g.lon < 0 ? 'W' : 'E');
        result.fields.push({ group: 'gps', tag: 0x0002, name: 'GPSLatitude', label: '위도',
          value: Math.abs(g.lat).toFixed(6) + '° ' + latRef + ' (' + g.latDms + ')' });
        result.fields.push({ group: 'gps', tag: 0x0004, name: 'GPSLongitude', label: '경도',
          value: Math.abs(g.lon).toFixed(6) + '° ' + lonRef + ' (' + g.lonDms + ')' });
      }
      if (g.altitude != null) {
        result.fields.push({ group: 'gps', tag: 0x0006, name: 'GPSAltitude', label: '고도',
          value: trimNum(g.altitude, 1) + ' m (' + (g.altitudeRef === 1 ? '해수면 아래' : '해수면 위') + ')' });
      }
      if (g.dateStamp || g.timeStamp) {
        result.fields.push({ group: 'gps', tag: 0x0007, name: 'GPSTimeStamp', label: 'GPS 시각 (UTC)',
          value: [g.dateStamp, g.timeStamp].filter(Boolean).join(' ') });
      }
      if (g.mapDatum) {
        result.fields.push({ group: 'gps', tag: 0x0012, name: 'GPSMapDatum', label: '측지계', value: g.mapDatum });
      }
    }
    result.hasGps = !!(result.gps && result.gps.lat != null && result.gps.lon != null);
    return result;
  }

  function pad2(n) {
    var v = Math.round(Number(n) || 0);
    return v < 10 ? '0' + v : String(v);
  }

  /* ── XMP 요약 ──────────────────────────────────────────────── */
  function xmpSummary(text) {
    var out = [];
    if (!text) return out;
    function grab(label, patterns) {
      for (var i = 0; i < patterns.length; i++) {
        var m = text.match(patterns[i]);
        if (m && m[1] && m[1].trim()) { out.push({ label: label, value: m[1].trim() }); return; }
      }
    }
    grab('제작 도구', [/xmp:CreatorTool="([^"]+)"/, /<xmp:CreatorTool>([^<]+)</]);
    grab('생성일', [/xmp:CreateDate="([^"]+)"/, /<xmp:CreateDate>([^<]+)</]);
    grab('수정일', [/xmp:ModifyDate="([^"]+)"/, /<xmp:ModifyDate>([^<]+)</]);
    grab('작성자', [/dc:creator="([^"]+)"/, /<dc:creator>[\s\S]*?<rdf:li[^>]*>([^<]+)</]);
    grab('제목', [/dc:title="([^"]+)"/, /<dc:title>[\s\S]*?<rdf:li[^>]*>([^<]+)</]);
    grab('설명', [/dc:description="([^"]+)"/, /<dc:description>[\s\S]*?<rdf:li[^>]*>([^<]+)</]);
    grab('도시', [/photoshop:City="([^"]+)"/]);
    grab('국가', [/photoshop:Country="([^"]+)"/]);
    return out;
  }

  /* ── IPTC (APP13 Photoshop resource 0x0404) ────────────────── */
  function decodeIptcText(b, s, e, utf8) {
    return utf8 ? decodeUtf8(b, s, e) : decodeTextSmart(b, s, e);
  }

  function parseIptc(b, start, end) {
    var items = [];
    /* Photoshop resource blocks: '8BIM' + id(2) + Pascal name(padded) + size(4) + data(padded) */
    var pos = start;
    if (startsWith(b, pos, end - pos, PHOTOSHOP_SIG)) pos += PHOTOSHOP_SIG.length;
    while (pos + 12 <= end) {
      if (!isAscii(b, pos, pos + 4, '8BIM')) break;
      var id = u16be(b, pos + 4);
      pos += 6;
      var nlen = b[pos] || 0;
      pos += 1 + nlen;
      if ((1 + nlen) % 2 !== 0) pos += 1;
      if (pos + 4 > end) break;
      var size = u32be(b, pos);
      pos += 4;
      if (size > end - pos) break;
      if (id === 0x0404) {
        var iptcStart = pos, iptcEnd = pos + size;
        /* CodedCharacterSet(1:90) 확인 → UTF-8 여부 */
        var utf8 = false;
        var p = iptcStart;
        while (p + 5 <= iptcEnd && b[p] === 0x1C) {
          var rec = b[p + 1], ds = b[p + 2], dl = u16be(b, p + 3);
          if (dl & 0x8000) {
            var nb = dl & 0x7FFF;
            if (nb > 4 || p + 5 + nb > iptcEnd) break;
            dl = 0;
            for (var k = 0; k < nb; k++) dl = dl * 256 + b[p + 5 + k];
            p += 5 + nb;
          } else p += 5;
          if (p + dl > iptcEnd) break;
          if (rec === 1 && ds === 90 && dl >= 3 && b[p] === 0x1B && b[p + 1] === 0x25 && b[p + 2] === 0x47) utf8 = true;
          p += dl;
        }
        p = iptcStart;
        while (p + 5 <= iptcEnd) {
          if (b[p] !== 0x1C) break;
          var record = b[p + 1], dataset = b[p + 2], len = u16be(b, p + 3);
          var hdr = 5;
          if (len & 0x8000) {
            var nbytes = len & 0x7FFF;
            if (nbytes > 4 || p + 5 + nbytes > iptcEnd) break;
            len = 0;
            for (var q = 0; q < nbytes; q++) len = len * 256 + b[p + 5 + q];
            hdr += nbytes;
          }
          var dStart = p + hdr;
          if (dStart + len > iptcEnd) break;
          if (record === 2 && len > 0 && dataset !== 0) {
            var key = record + ':' + dataset;
            var raw = decodeIptcText(b, dStart, dStart + len, utf8);
            items.push({ record: record, dataset: dataset, key: key,
              label: IPTC_LABELS[key] || ('IPTC ' + key), value: raw.replace(/\0+$/, '') });
          }
          p = dStart + len;
        }
      }
      pos += size + (size % 2);
    }
    return items;
  }
  function isAscii(b, s, e, text) {
    if (e - s !== text.length) return false;
    for (var i = 0; i < text.length; i++) if (b[s + i] !== text.charCodeAt(i)) return false;
    return true;
  }

  /* ── 공통 결과 뼈대 ────────────────────────────────────────── */
  function baseResult(format, formatLabel, mime, size) {
    return {
      ok: false, format: format, formatLabel: formatLabel, mime: mime, size: size,
      width: 0, height: 0,
      exif: { present: false, fields: [], orientation: null, gps: null },
      xmp: { present: false, length: 0, text: '', summary: [] },
      iptc: { present: false, items: [] },
      comments: [],
      pngText: [],
      time: null,
      chunks: [],
      metadataCount: 0,
      exifFieldCount: 0,
      hasMetadata: false,
      categories: []
    };
  }

  /* ── JPEG ──────────────────────────────────────────────────── */
  function isJpeg(b) { return b.length >= 4 && b[0] === 0xFF && b[1] === 0xD8; }

  /* ISO BMFF ftyp 박스의 major brand로 HEIC/HEIF 계열 판별 */
  function isHeic(b) {
    if (!b || b.length < 12) return false;
    if (ascii(b, 4, 8) !== 'ftyp') return false;
    return !!HEIF_BRANDS[ascii(b, 8, 12).toLowerCase()];
  }

  /* 마커 뒤 세그먼트를 걸어가는 공통 루틴. onSegment가 true를 반환하면 그 세그먼트는 버린다(제거). */
  function walkJpeg(b, onSegment) {
    var len = b.length;
    var pos = 2;
    while (pos < len) {
      if (b[pos] !== 0xFF) break;
      var segStart = pos;
      while (pos < len && b[pos] === 0xFF) pos++;
      if (pos >= len) { onSegment({ marker: -1, segStart: segStart, segEnd: len }); break; }
      var marker = b[pos]; pos++;
      if (marker === 0xD8) { onSegment({ marker: marker, segStart: segStart, segEnd: pos, standalone: true }); continue; }
      if (marker === 0xD9) { onSegment({ marker: marker, segStart: segStart, segEnd: len }); pos = len; break; }
      if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
        onSegment({ marker: marker, segStart: segStart, segEnd: pos, standalone: true }); continue;
      }
      if (pos + 2 > len) { onSegment({ marker: marker, segStart: segStart, segEnd: len, truncated: true }); pos = len; break; }
      var segLen = u16be(b, pos);
      if (segLen < 2 || pos + segLen > len) {
        onSegment({ marker: marker, segStart: segStart, segEnd: len, truncated: true }); pos = len; break;
      }
      var payload = pos + 2;
      var payloadLen = segLen - 2;
      if (marker === 0xDA) {
        /* SOS — 이후 엔트로피 부호화 데이터는 FF00 스터핑·RST 마커만 건너뛰며 다음 마커까지 */
        var i = pos + segLen;
        while (i < len - 1) {
          if (b[i] === 0xFF) {
            var nx = b[i + 1];
            if (nx === 0x00 || (nx >= 0xD0 && nx <= 0xD7)) { i += 2; continue; }
            if (nx === 0xFF) { i += 1; continue; }
            break;
          }
          i++;
        }
        onSegment({ marker: marker, segStart: segStart, segEnd: i, payload: payload, payloadLen: payloadLen });
        pos = i;
        continue;
      }
      onSegment({ marker: marker, segStart: segStart, segEnd: pos + segLen, payload: payload, payloadLen: payloadLen });
      pos += segLen;
    }
    if (pos < len) onSegment({ marker: -1, segStart: pos, segEnd: len });
  }

  function jpegSegmentMeta(b, seg) {
    var m = seg.marker;
    if (m === 0xE1) {
      if (startsWith(b, seg.payload, seg.payloadLen, EXIF_SIG)) return { kind: 'exif', label: 'APP1 EXIF' };
      if (startsWith(b, seg.payload, seg.payloadLen, XMP_SIG)) return { kind: 'xmp', label: 'APP1 XMP' };
      if (startsWith(b, seg.payload, seg.payloadLen, XMP_EXT_SIG)) return { kind: 'xmp-ext', label: 'APP1 확장 XMP' };
    } else if (m === 0xED) return { kind: 'iptc', label: 'APP13 IPTC/Photoshop' };
    else if (m === 0xFE) return { kind: 'com', label: 'COM 주석' };
    return null;
  }

  function parseJpeg(b) {
    var out = baseResult('jpeg', 'JPEG', 'image/jpeg', b.length);
    var exifParsed = null, xmpText = '', xmpPresent = false, iptcItems = [], app13Present = false;
    var comments = [];
    walkJpeg(b, function (seg) {
      if (seg.standalone || seg.marker === -1 || seg.truncated) return;
      if (seg.marker === 0xDA) return;
      var meta = jpegSegmentMeta(b, seg);
      if (meta) {
        out.chunks.push({ label: meta.label, kind: meta.kind, bytes: seg.segEnd - seg.segStart });
        if (meta.kind === 'exif') {
          var t = parseTiff(b, seg.payload + 6, seg.payloadLen - 6);
          if (t.ok) exifParsed = t;
        } else if (meta.kind === 'xmp') {
          xmpPresent = true;
          if (!xmpText) xmpText = decodeUtf8(b, seg.payload + XMP_SIG.length, seg.payload + seg.payloadLen);
        } else if (meta.kind === 'xmp-ext') {
          xmpPresent = true;
        } else if (meta.kind === 'iptc') {
          app13Present = true;
          var items = parseIptc(b, seg.payload, seg.payload + seg.payloadLen);
          for (var i = 0; i < items.length; i++) iptcItems.push(items[i]);
        } else if (meta.kind === 'com') {
          comments.push(decodeTextSmart(b, seg.payload, seg.payload + seg.payloadLen).replace(/\0+$/, '').trim());
        }
        return;
      }
      /* SOF: 크기 읽기 */
      if (seg.marker >= 0xC0 && seg.marker <= 0xCF && seg.marker !== 0xC4 && seg.marker !== 0xC8 && seg.marker !== 0xCC) {
        if (seg.payloadLen >= 5) {
          out.height = u16be(b, seg.payload + 1);
          out.width = u16be(b, seg.payload + 3);
        }
      }
    });
    if (exifParsed) {
      out.exif.present = true;
      out.exif.fields = exifParsed.fields;
      out.exif.orientation = exifParsed.orientation;
      out.exif.gps = exifParsed.gps;
    }
    if (xmpPresent) {
      out.xmp.present = true;
      out.xmp.text = xmpText;
      out.xmp.length = xmpText.length;
      out.xmp.summary = xmpSummary(xmpText);
    }
    if (app13Present) {
      out.iptc.present = true;
      out.iptc.items = iptcItems;
    }
    out.comments = comments;
    return out;
  }

  function cleanJpeg(b) {
    var parts = [b.subarray(0, 2)];
    var removed = [];
    var removedBytes = 0;
    walkJpeg(b, function (seg) {
      if (seg.marker === -1 || seg.standalone || seg.truncated) {
        parts.push(b.subarray(seg.segStart, seg.segEnd));
        return;
      }
      if (seg.marker === 0xDA) {
        parts.push(b.subarray(seg.segStart, seg.segEnd));
        return;
      }
      var meta = jpegSegmentMeta(b, seg);
      if (meta) {
        var size = seg.segEnd - seg.segStart;
        removed.push({ label: meta.label, bytes: size });
        removedBytes += size;
        return;
      }
      parts.push(b.subarray(seg.segStart, seg.segEnd));
    });
    var total = 0;
    for (var i = 0; i < parts.length; i++) total += parts[i].length;
    return { ok: true, format: 'jpeg', bytes: concatParts(parts, total), removed: removed, removedBytes: removedBytes };
  }

  /* ── PNG ───────────────────────────────────────────────────── */
  function isPng(b) {
    if (b.length < 8) return false;
    for (var i = 0; i < 8; i++) if (b[i] !== PNG_SIG[i]) return false;
    return true;
  }

  function parsePng(b) {
    var out = baseResult('png', 'PNG', 'image/png', b.length);
    var pos = 8;
    var exifParsed = null;
    while (pos + 12 <= b.length) {
      var clen = u32be(b, pos);
      var type = ascii(b, pos + 4, pos + 8);
      var dStart = pos + 8;
      var dEnd = dStart + clen;
      var next = dEnd + 4;
      if (next > b.length) break;
      if (type === 'IHDR' && clen >= 8) {
        out.width = u32be(b, dStart);
        out.height = u32be(b, dStart + 4);
      } else if (type === 'eXIf') {
        out.chunks.push({ label: PNG_META_TYPES.eXIf, kind: 'exif', bytes: clen });
        var tOff = dStart, tLen = clen;
        if (startsWith(b, dStart, clen, EXIF_SIG)) { tOff += 6; tLen -= 6; }
        var t = parseTiff(b, tOff, tLen);
        if (t.ok) exifParsed = t;
      } else if (type === 'tEXt') {
        var z = findZero(b, dStart, dEnd);
        var kw = decodeTextSmart(b, dStart, z);
        var tx = decodeTextSmart(b, z + 1, dEnd);
        out.pngText.push({ type: 'tEXt', keyword: kw, text: tx, compressed: false, bytes: clen });
        out.chunks.push({ label: PNG_META_TYPES.tEXt + ' — ' + kw, kind: 'text', bytes: clen });
      } else if (type === 'zTXt') {
        var z2 = findZero(b, dStart, dEnd);
        var kw2 = decodeTextSmart(b, dStart, z2);
        out.pngText.push({ type: 'zTXt', keyword: kw2, text: null, compressed: true, bytes: clen,
          dataStart: z2 + 2, dataEnd: dEnd });
        out.chunks.push({ label: PNG_META_TYPES.zTXt + ' — ' + kw2, kind: 'text', bytes: clen });
      } else if (type === 'iTXt') {
        var z3 = findZero(b, dStart, dEnd);
        var kw3 = decodeTextSmart(b, dStart, z3);
        var compFlag = z3 + 1 < dEnd ? b[z3 + 1] : 0;
        var compMethod = z3 + 2 < dEnd ? b[z3 + 2] : 0;
        var langEnd = findZero(b, z3 + 3, dEnd);
        var transEnd = findZero(b, langEnd + 1, dEnd);
        var textStart = transEnd + 1;
        var itxtText = null;
        if (!compFlag) itxtText = decodeUtf8(b, textStart, dEnd);
        out.pngText.push({ type: 'iTXt', keyword: kw3, text: itxtText, compressed: !!compFlag,
          language: decodeTextSmart(b, z3 + 3, langEnd),
          dataStart: compFlag ? textStart : 0, dataEnd: compFlag ? dEnd : 0, bytes: clen });
        out.chunks.push({ label: PNG_META_TYPES.iTXt + ' — ' + kw3, kind: 'text', bytes: clen });
      } else if (type === 'tIME' && clen >= 7) {
        var yr = u16be(b, dStart), mo = b[dStart + 2], dy = b[dStart + 3];
        var hh = b[dStart + 4], mi = b[dStart + 5], se = b[dStart + 6];
        out.time = { present: true, raw: yr + '-' + pad2(mo) + '-' + pad2(dy) + ' ' + pad2(hh) + ':' + pad2(mi) + ':' + pad2(se) };
        out.chunks.push({ label: PNG_META_TYPES.tIME, kind: 'time', bytes: clen });
      } else if (type === 'IEND') {
        pos = next;
        break;
      }
      pos = next;
    }
    if (exifParsed) {
      out.exif.present = true;
      out.exif.fields = exifParsed.fields;
      out.exif.orientation = exifParsed.orientation;
      out.exif.gps = exifParsed.gps;
    }
    return out;
  }

  function cleanPng(b) {
    var parts = [b.subarray(0, 8)];
    var removed = [], removedBytes = 0;
    var pos = 8;
    while (pos + 12 <= b.length) {
      var clen = u32be(b, pos);
      var type = ascii(b, pos + 4, pos + 8);
      var dStart = pos + 8;
      var next = dStart + clen + 4;
      if (next > b.length) break;
      if (PNG_META_TYPES[type]) {
        removed.push({ label: PNG_META_TYPES[type], bytes: clen + 12 });
        removedBytes += clen + 12;
      } else {
        parts.push(b.subarray(pos, next));
      }
      pos = next;
      if (type === 'IEND') break;
    }
    if (pos < b.length) parts.push(b.subarray(pos));
    var total = 0;
    for (var i = 0; i < parts.length; i++) total += parts[i].length;
    return { ok: true, format: 'png', bytes: concatParts(parts, total), removed: removed, removedBytes: removedBytes };
  }

  /* ── WebP ──────────────────────────────────────────────────── */
  function isWebp(b) {
    if (b.length < 12) return false;
    return ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP';
  }

  function parseWebp(b) {
    var out = baseResult('webp', 'WebP', 'image/webp', b.length);
    var exifParsed = null, xmpText = '';
    var pos = 12;
    while (pos + 8 <= b.length) {
      var fourcc = ascii(b, pos, pos + 4);
      var size = u32le(b, pos + 4);
      var dStart = pos + 8;
      var dEnd = dStart + size;
      if (dEnd > b.length) break;
      var pad = size & 1;
      if (fourcc === 'VP8X' && size >= 10) {
        if (!out.width) {
          out.width = 1 + u24le(b, dStart + 4);
          out.height = 1 + u24le(b, dStart + 7);
        }
        out.vp8xFlags = out.vp8xFlags === undefined ? b[dStart] : out.vp8xFlags;
      } else if (fourcc === 'VP8 ' && size >= 10) {
        if (!out.width && b[dStart + 3] === 0x9D && b[dStart + 4] === 0x01 && b[dStart + 5] === 0x2A) {
          out.width = u16le(b, dStart + 6) & 0x3FFF;
          out.height = u16le(b, dStart + 8) & 0x3FFF;
        }
      } else if (fourcc === 'VP8L' && size >= 5 && b[dStart] === 0x2F) {
        if (!out.width) {
          var bits = u32le(b, dStart + 1);
          out.width = (bits & 0x3FFF) + 1;
          out.height = ((bits >>> 14) & 0x3FFF) + 1;
        }
      } else if (fourcc === 'EXIF') {
        out.chunks.push({ label: 'EXIF', kind: 'exif', bytes: size });
        var tOff = dStart, tLen = size;
        if (startsWith(b, dStart, size, EXIF_SIG)) { tOff += 6; tLen -= 6; }
        var t = parseTiff(b, tOff, tLen);
        if (t.ok) exifParsed = t;
      } else if (fourcc === 'XMP ') {
        out.chunks.push({ label: 'XMP', kind: 'xmp', bytes: size });
        xmpText = decodeUtf8(b, dStart, dEnd);
      }
      pos = dEnd + pad;
    }
    if (exifParsed) {
      out.exif.present = true;
      out.exif.fields = exifParsed.fields;
      out.exif.orientation = exifParsed.orientation;
      out.exif.gps = exifParsed.gps;
    }
    if (out.chunks.some(function (c) { return c.kind === 'xmp'; })) {
      out.xmp.present = true;
      out.xmp.text = xmpText;
      out.xmp.length = xmpText.length;
      out.xmp.summary = xmpSummary(xmpText);
    }
    return out;
  }

  function cleanWebp(b) {
    var outChunks = [];
    var removed = [], removedBytes = 0;
    var pos = 12;
    var removedFlagBits = 0;
    while (pos + 8 <= b.length) {
      var fourcc = ascii(b, pos, pos + 4);
      var size = u32le(b, pos + 4);
      var dStart = pos + 8;
      var dEnd = dStart + size;
      if (dEnd > b.length) break;
      var pad = size & 1;
      var chunkEnd = dEnd + pad;
      if (WEBP_META_TYPES[fourcc]) {
        removed.push({ label: WEBP_META_TYPES[fourcc], bytes: size });
        removedBytes += size;
        if (fourcc === 'EXIF') removedFlagBits |= VP8X_EXIF;
        if (fourcc === 'XMP ') removedFlagBits |= VP8X_XMP;
      } else if (fourcc === 'VP8X' && size >= 1) {
        /* flags 비트만 지우고 나머지(캔버스 크기 등)는 그대로 복사 */
        var copy = new Uint8Array(chunkEnd - pos);
        copy.set(b.subarray(pos, chunkEnd));
        copy[8] = copy[8] & ~removedFlagBits; /* 아직 못 만난 메타 chunk의 비트는 뒤에서 한 번 더 정리 */
        outChunks.push({ fourcc: fourcc, copy: copy, flagsIndex: 8 });
      } else {
        outChunks.push({ fourcc: fourcc, copy: b.subarray(pos, chunkEnd) });
      }
      pos = chunkEnd;
    }
    /* VP8X 는 보통 EXIF/XMP 보다 앞에 오므로, 남아 있는 메타 비트를 최종적으로 정리 */
    for (var i = 0; i < outChunks.length; i++) {
      if (outChunks[i].fourcc === 'VP8X') outChunks[i].copy[outChunks[i].flagsIndex] &= ~removedFlagBits;
    }
    var totalData = 4; /* "WEBP" */
    for (var j = 0; j < outChunks.length; j++) totalData += outChunks[j].copy.length;
    var out = new Uint8Array(8 + totalData);
    out.set(strCodes('RIFF'), 0);
    out.set(strCodes('WEBP'), 8);
    var off = 12;
    for (var k = 0; k < outChunks.length; k++) { out.set(outChunks[k].copy, off); off += outChunks[k].copy.length; }
    var riffSize = totalData;
    out[4] = riffSize & 0xFF;
    out[5] = (riffSize >>> 8) & 0xFF;
    out[6] = (riffSize >>> 16) & 0xFF;
    out[7] = (riffSize >>> 24) & 0xFF;
    return { ok: true, format: 'webp', bytes: out, removed: removed, removedBytes: removedBytes };
  }

  /* ── 공개 API ──────────────────────────────────────────────── */
  function parseImage(input) {
    var b = toBytes(input);
    if (!b.length) return { ok: false, format: null, error: '빈 파일입니다.' };
    var res;
    if (isJpeg(b)) res = parseJpeg(b);
    else if (isPng(b)) res = parsePng(b);
    else if (isWebp(b)) res = parseWebp(b);
    else if (isHeic(b)) return { ok: false, format: 'heic', isHeic: true, error: HEIC_MESSAGE };
    else return { ok: false, format: null, error: '지원하지 않는 파일 형식입니다. JPEG, PNG, WebP 이미지만 지원합니다.' };
    res.ok = true;
    res.exifFieldCount = res.exif.fields.length;
    res.metadataCount = res.chunks.length;
    res.hasMetadata = res.metadataCount > 0 || res.exifFieldCount > 0;
    res.categories = buildCategories(res);
    return res;
  }

  function buildCategories(res) {
    var cats = [];
    if (res.exif.present) cats.push('EXIF ' + res.exifFieldCount + '개 항목');
    if (res.exif.gps && res.exif.gps.lat != null && res.exif.gps.lon != null) cats.push('GPS 위치');
    if (res.xmp.present) cats.push('XMP');
    if (res.iptc.present) cats.push('IPTC' + (res.iptc.items.length ? ' ' + res.iptc.items.length + '개' : ''));
    if (res.comments && res.comments.length) cats.push('주석 ' + res.comments.length + '개');
    if (res.pngText && res.pngText.length) cats.push('텍스트 청크 ' + res.pngText.length + '개');
    if (res.time && res.time.present) cats.push('tIME');
    return cats;
  }

  function removeMetadata(input) {
    var b = toBytes(input);
    var r;
    if (isJpeg(b)) r = cleanJpeg(b);
    else if (isPng(b)) r = cleanPng(b);
    else if (isWebp(b)) r = cleanWebp(b);
    else if (isHeic(b)) return { ok: false, isHeic: true, error: HEIC_MESSAGE };
    else return { ok: false, error: '지원하지 않는 파일 형식입니다. JPEG, PNG, WebP 이미지만 지원합니다.' };
    r.originalSize = b.length;
    r.size = r.bytes.length;
    return r;
  }

  function recheckImage(input) {
    var p = parseImage(input);
    if (!p.ok) {
      return { ok: false, error: p.error, clean: false, metadataCount: -1, exifFieldCount: -1, remaining: [] };
    }
    var remaining = p.chunks.map(function (c) { return c.label; });
    return {
      ok: true,
      format: p.format,
      formatLabel: p.formatLabel,
      metadataCount: p.metadataCount,
      exifFieldCount: p.exifFieldCount,
      remaining: remaining,
      clean: p.metadataCount === 0 && p.exifFieldCount === 0,
      parsed: p
    };
  }

  return {
    parseImage: parseImage,
    removeMetadata: removeMetadata,
    isHeic: isHeic,
    HEIC_MESSAGE: HEIC_MESSAGE,
    recheckImage: recheckImage,
    parseTiff: parseTiff,
    orientationLabel: orientationLabel,
    gpsToDecimal: gpsToDecimal,
    formatBytes: formatBytes,
    prettyDateTime: prettyDateTime,
    xmpSummary: xmpSummary,
    ORIENTATION_LABELS: ORIENTATION_LABELS,
    PNG_META_TYPES: PNG_META_TYPES,
    WEBP_META_TYPES: WEBP_META_TYPES
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ExifCore;
