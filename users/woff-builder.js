/**
 * Jen-On handwriting WOFF builder — pure browser JS, no dependencies.
 *
 * Converts drawn pen strokes into real TrueType outlines (round-capped
 * capsules unioned with non-zero winding) and packs them into an
 * uncompressed WOFF 1.0 file with sfnt tables:
 * cmap, glyf, head, hhea, hmtx, loca, maxp, name, OS/2, post.
 *
 * Glyph input format:
 *   { "A": { strokes: [ { w: 31.25, pts: [[x0,y0],[x1,y1],...] } ] }, ... }
 * x/y are normalized 0..1 inside a square glyph cell; w is stroke diameter
 * in font units (em = 1000, top = 800, baseline = -200).
 */
(function (global) {
  "use strict";

  var CHARSETS = {
    upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""),
    lower: "abcdefghijklmnopqrstuvwxyz".split(""),
    digits: "0123456789".split(""),
    symbols: [".", ",", "!", "?", "'", '"', ":", ";", "-", "_", "(", ")", "&", "@", "#", "%", "+", "=", "/", "$", "*"]
  };
  var ALL_CHARS = CHARSETS.upper.concat(CHARSETS.lower, CHARSETS.digits, CHARSETS.symbols);

  var UNITS_PER_EM = 1000;
  var ASCENDER = 800;
  var DESCENDER = -200;
  var BASELINE_NORM = 0.8;
  var SIDE_BEARING = 50;
  var SPACE_ADVANCE = 280;
  var SIMPLIFY_TOLERANCE = 3.0; // font units
  var CIRCLE_SEGMENTS = 10;
  var CAPSULE_STEPS = 4;

  function align4(n) { return (n + 3) & ~3; }

  function pushU16(arr, v) {
    v = v & 0xFFFF;
    arr.push((v >>> 8) & 0xFF, v & 0xFF);
  }
  function pushI16(arr, v) {
    if (v < 0) v = v + 0x10000;
    pushU16(arr, v);
  }
  function pushU32(arr, v) {
    v = v >>> 0;
    arr.push((v >>> 24) & 0xFF, (v >>> 16) & 0xFF, (v >>> 8) & 0xFF, v & 0xFF);
  }
  function pushI32(arr, v) {
    pushU32(arr, v >>> 0);
  }
  function pushTag(arr, tag) {
    for (var i = 0; i < 4; i++) arr.push(tag.charCodeAt(i) & 0xFF);
  }
  function pushU64(arr, v) {
    var hi = Math.floor(v / 4294967296);
    var lo = v - hi * 4294967296;
    pushU32(arr, hi >>> 0);
    pushU32(arr, lo >>> 0);
  }

  function byteChecksum(bytes) {
    var sum = 0;
    var len = bytes.length;
    for (var i = 0; i < len; i += 4) {
      var b0 = bytes[i] || 0;
      var b1 = bytes[i + 1] || 0;
      var b2 = bytes[i + 2] || 0;
      var b3 = bytes[i + 3] || 0;
      sum = (sum + (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)) >>> 0;
    }
    return sum >>> 0;
  }

  function signedArea(poly) {
    var sum = 0;
    for (var i = 0; i < poly.length; i++) {
      var p = poly[i];
      var q = poly[(i + 1) % poly.length];
      sum += p[0] * q[1] - q[0] * p[1];
    }
    return sum / 2;
  }

  function ensureClockwise(poly) {
    if (signedArea(poly) > 0) poly.reverse();
    return poly;
  }

  function circleContour(cx, cy, r, segments) {
    segments = segments || CIRCLE_SEGMENTS;
    var pts = [];
    for (var i = 0; i < segments; i++) {
      var a = -(Math.PI * 2) * (i / segments);
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return ensureClockwise(pts);
  }

  function capsuleContour(ax, ay, bx, by, r) {
    var dx = bx - ax;
    var dy = by - ay;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (len < 0.25) {
      return circleContour((ax + bx) / 2, (ay + by) / 2, r);
    }
    var ang = Math.atan2(dy, dx);
    var nx = Math.cos(ang + Math.PI / 2);
    var ny = Math.sin(ang + Math.PI / 2);
    var steps = CAPSULE_STEPS;
    var pts = [];
    pts.push([ax + nx * r, ay + ny * r]);
    pts.push([bx + nx * r, by + ny * r]);
    for (var i = 1; i <= steps; i++) {
      var th = ang + Math.PI / 2 - (Math.PI * i) / steps;
      pts.push([bx + Math.cos(th) * r, by + Math.sin(th) * r]);
    }
    pts.push([ax - nx * r, ay - ny * r]);
    for (var j = 1; j < steps; j++) {
      var th2 = ang + Math.PI / 2 - (Math.PI * (j + steps)) / steps;
      pts.push([ax + Math.cos(th2) * r, ay + Math.sin(th2) * r]);
    }
    return ensureClockwise(pts);
  }

  function rectContour(x0, y0, x1, y1, clockwise) {
    var pts = [[x0, y0], [x0, y1], [x1, y1], [x1, y0]];
    ensureClockwise(pts);
    if (!clockwise) pts.reverse();
    return pts;
  }

  function pointSegmentDistSq(p, a, b) {
    var dx = b[0] - a[0];
    var dy = b[1] - a[1];
    if (dx === 0 && dy === 0) {
      var ex = p[0] - a[0];
      var ey = p[1] - a[1];
      return ex * ex + ey * ey;
    }
    var t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    var px = a[0] + t * dx;
    var py = a[1] + t * dy;
    var qx = p[0] - px;
    var qy = p[1] - py;
    return qx * qx + qy * qy;
  }

  // Ramer-Douglas-Peucker polyline simplification.
  function simplifyPolyline(points, eps) {
    if (points.length <= 2) return points.slice();
    var keep = new Uint8Array(points.length);
    keep[0] = 1;
    keep[points.length - 1] = 1;
    var stack = [[0, points.length - 1]];
    var eps2 = eps * eps;
    while (stack.length) {
      var pair = stack.pop();
      var first = pair[0];
      var last = pair[1];
      var maxD = 0;
      var idx = -1;
      for (var i = first + 1; i < last; i++) {
        var d = pointSegmentDistSq(points[i], points[first], points[last]);
        if (d > maxD) {
          maxD = d;
          idx = i;
        }
      }
      if (idx !== -1 && maxD > eps2) {
        keep[idx] = 1;
        stack.push([first, idx]);
        stack.push([idx, last]);
      }
    }
    var out = [];
    for (var k = 0; k < points.length; k++) {
      if (keep[k]) out.push(points[k]);
    }
    return out;
  }

  function strokeToContours(stroke) {
    if (!stroke || !Array.isArray(stroke.pts) || !stroke.pts.length) return [];
    var fpts = [];
    for (var i = 0; i < stroke.pts.length; i++) {
      var p = stroke.pts[i];
      if (!p || !isFinite(p[0]) || !isFinite(p[1])) continue;
      var x = Math.max(-100, Math.min(1100, p[0] * UNITS_PER_EM));
      var y = ASCENDER - Math.max(-200, Math.min(1200, p[1] * UNITS_PER_EM));
      if (fpts.length) {
        var prev = fpts[fpts.length - 1];
        if (Math.abs(prev[0] - x) < 0.01 && Math.abs(prev[1] - y) < 0.01) continue;
      }
      fpts.push([x, y]);
    }
    if (!fpts.length) return [];
    var w = Number(stroke.w);
    if (!isFinite(w) || w < 4) w = 31.25;
    var r = Math.max(2, w / 2);
    var pts = fpts.length > 2 ? simplifyPolyline(fpts, SIMPLIFY_TOLERANCE) : fpts;
    var contours = [];
    if (pts.length === 1) {
      contours.push(circleContour(pts[0][0], pts[0][1], r));
      return contours;
    }
    for (var c = 0; c < pts.length; c++) {
      contours.push(circleContour(pts[c][0], pts[c][1], r));
    }
    for (var s = 1; s < pts.length; s++) {
      contours.push(capsuleContour(pts[s - 1][0], pts[s - 1][1], pts[s][0], pts[s][1], r));
    }
    return contours;
  }

  function cleanContour(contour) {
    var out = [];
    for (var i = 0; i < contour.length; i++) {
      var p = contour[i];
      if (!out.length || Math.abs(out[out.length - 1][0] - p[0]) > 0.0001 || Math.abs(out[out.length - 1][1] - p[1]) > 0.0001) {
        out.push(p);
      }
    }
    if (out.length > 1) {
      var a = out[0];
      var b = out[out.length - 1];
      if (Math.abs(a[0] - b[0]) < 0.0001 && Math.abs(a[1] - b[1]) < 0.0001) out.pop();
    }
    return out;
  }

  function polygonsBounds(contours) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < contours.length; i++) {
      for (var j = 0; j < contours[i].length; j++) {
        var x = contours[i][j][0];
        var y = contours[i][j][1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  function makeInkGlyph(glyphData) {
    if (!glyphData || !Array.isArray(glyphData.strokes)) return null;
    var contours = [];
    for (var s = 0; s < glyphData.strokes.length; s++) {
      var pieces = strokeToContours(glyphData.strokes[s]);
      for (var p = 0; p < pieces.length; p++) contours.push(pieces[p]);
    }
    if (!contours.length) return null;

    var bounds = polygonsBounds(contours);
    var shiftX = SIDE_BEARING - bounds.minX;
    var clean = [];
    for (var i = 0; i < contours.length; i++) {
      var poly = [];
      for (var j = 0; j < contours[i].length; j++) {
        poly.push([
          Math.round(contours[i][j][0] + shiftX),
          Math.round(contours[i][j][1])
        ]);
      }
      poly = cleanContour(poly);
      if (poly.length >= 3) {
        ensureClockwise(poly);
        clean.push(poly);
      }
    }
    if (!clean.length) return null;
    var b = polygonsBounds(clean);
    var advance = Math.max(100, Math.min(2000, Math.round(b.maxX + SIDE_BEARING)));
    return {
      contours: clean,
      xMin: b.minX,
      yMin: b.minY,
      xMax: b.maxX,
      yMax: b.maxY,
      lsb: b.minX,
      advanceWidth: advance
    };
  }

  function makeNotdefGlyph() {
    var outer = rectContour(40, -150, 960, 750, true);
    var inner = rectContour(120, -90, 880, 690, false);
    return {
      contours: [outer, inner],
      xMin: 40,
      yMin: -150,
      xMax: 960,
      yMax: 750,
      lsb: 40,
      advanceWidth: 1000
    };
  }

  function makeSpaceGlyph() {
    return {
      contours: [],
      xMin: 0,
      yMin: 0,
      xMax: 0,
      yMax: 0,
      lsb: 0,
      advanceWidth: SPACE_ADVANCE
    };
  }

  function encodeGlyph(glyph) {
    var bytes = [];
    if (!glyph || !glyph.contours.length) return bytes;
    var contours = glyph.contours;
    pushI16(bytes, contours.length);
    pushI16(bytes, glyph.xMin);
    pushI16(bytes, glyph.yMin);
    pushI16(bytes, glyph.xMax);
    pushI16(bytes, glyph.yMax);
    var endPts = [];
    var flags = [];
    var xDeltas = [];
    var yDeltas = [];
    var totalPoints = 0;
    var prevX = 0;
    var prevY = 0;
    for (var c = 0; c < contours.length; c++) {
      totalPoints += contours[c].length;
      endPts.push(totalPoints - 1);
      for (var i = 0; i < contours[c].length; i++) {
        var pt = contours[c][i];
        var dx = pt[0] - prevX;
        var dy = pt[1] - prevY;
        prevX = pt[0];
        prevY = pt[1];
        var flag = 0x01; // on-curve
        if (dx === 0) flag |= 0x10; // same x
        if (dy === 0) flag |= 0x20; // same y
        flags.push(flag);
        if (dx !== 0) xDeltas.push(dx);
        if (dy !== 0) yDeltas.push(dy);
      }
    }
    for (var e = 0; e < endPts.length; e++) pushU16(bytes, endPts[e]);
    pushU16(bytes, 0); // instructionLength
    for (var f = 0; f < flags.length; f++) bytes.push(flags[f]);
    for (var x = 0; x < xDeltas.length; x++) pushI16(bytes, xDeltas[x]);
    for (var y = 0; y < yDeltas.length; y++) pushI16(bytes, yDeltas[y]);
    return bytes;
  }

  function buildCmap(mapped) {
    var entries = mapped.slice().sort(function (a, b) { return a[0] - b[0]; });
    var segCount = entries.length + 1;
    var subLen = 16 + 8 * segCount;
    var bytes = [];
    pushU16(bytes, 0); // version
    pushU16(bytes, 1); // numTables
    pushU16(bytes, 3); // platformID Windows
    pushU16(bytes, 1); // encodingID Unicode BMP
    pushU32(bytes, 12); // subtable offset
    pushU16(bytes, 4); // format
    pushU16(bytes, subLen);
    pushU16(bytes, 0); // language
    pushU16(bytes, segCount * 2);
    var entrySelector = Math.floor(Math.log(segCount) / Math.LN2);
    var searchRange = 2 * Math.pow(2, entrySelector);
    pushU16(bytes, searchRange);
    pushU16(bytes, entrySelector);
    pushU16(bytes, segCount * 2 - searchRange);
    for (var i = 0; i < entries.length; i++) pushU16(bytes, entries[i][0]);
    pushU16(bytes, 0xFFFF);
    pushU16(bytes, 0); // reservedPad
    for (var j = 0; j < entries.length; j++) pushU16(bytes, entries[j][0]);
    pushU16(bytes, 0xFFFF);
    for (var k = 0; k < entries.length; k++) {
      pushU16(bytes, (entries[k][1] - entries[k][0]) & 0xFFFF);
    }
    pushU16(bytes, 1); // 0xFFFF + 1 -> glyph 0
    for (var r = 0; r < segCount; r++) pushU16(bytes, 0);
    return bytes;
  }

  function utf16be(s) {
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      out.push((c >>> 8) & 0xFF, c & 0xFF);
    }
    return out;
  }

  function buildNameTable(family, subfamily, unique, full, version, psName) {
    var names = [
      [1, family],
      [2, subfamily],
      [3, unique],
      [4, full],
      [5, version],
      [6, psName]
    ];
    var records = [];
    var strings = [];
    for (var i = 0; i < names.length; i++) {
      var id = names[i][0];
      var sb = utf16be(names[i][1]);
      pushU16(records, 3);
      pushU16(records, 1);
      pushU16(records, 0x0409);
      pushU16(records, id);
      pushU16(records, sb.length);
      pushU16(records, strings.length);
      for (var j = 0; j < sb.length; j++) strings.push(sb[j]);
    }
    var bytes = [];
    pushU16(bytes, 0); // format 0
    pushU16(bytes, names.length);
    pushU16(bytes, 6 + records.length);
    for (var r = 0; r < records.length; r++) bytes.push(records[r]);
    for (var s = 0; s < strings.length; s++) bytes.push(strings[s]);
    return bytes;
  }

  function buildFont(glyphsByChar) {
    if (!glyphsByChar || typeof glyphsByChar !== "object") return null;

    var drawn = {};
    var drawnCount = 0;
    for (var ch in glyphsByChar) {
      if (!Object.prototype.hasOwnProperty.call(glyphsByChar, ch)) continue;
      if (ch.length !== 1) continue;
      var ink = makeInkGlyph(glyphsByChar[ch]);
      if (ink) {
        drawn[ch] = ink;
        drawnCount++;
      }
    }
    if (!drawnCount) return null;

    var glyphs = [makeNotdefGlyph(), makeSpaceGlyph()];
    var charGid = {};
    for (var a = 0; a < ALL_CHARS.length; a++) {
      var c = ALL_CHARS[a];
      if (drawn[c]) {
        charGid[c] = glyphs.length;
        glyphs.push(drawn[c]);
      }
    }

    var mapped = [[0x20, 1]];
    var codepointSeen = { 32: true };
    for (var m = 0; m < ALL_CHARS.length; m++) {
      var chr = ALL_CHARS[m];
      var cp = chr.codePointAt(0);
      if (codepointSeen[cp]) continue;
      if (charGid[chr] !== undefined) {
        mapped.push([cp, charGid[chr]]);
        codepointSeen[cp] = true;
      } else if (chr >= "a" && chr <= "z" && charGid[chr.toUpperCase()] !== undefined) {
        mapped.push([cp, charGid[chr.toUpperCase()]]);
        codepointSeen[cp] = true;
      }
    }
    mapped.sort(function (a, b) { return a[0] - b[0]; });

    var numGlyphs = glyphs.length;

    // glyf + loca
    var glyfBytes = [];
    var locaOffsets = [];
    var maxPoints = 0;
    var maxContours = 0;
    for (var g = 0; g < glyphs.length; g++) {
      locaOffsets.push(glyfBytes.length);
      var glyph = glyphs[g];
      var ptsCount = 0;
      for (var cc = 0; cc < glyph.contours.length; cc++) ptsCount += glyph.contours[cc].length;
      if (ptsCount > maxPoints) maxPoints = ptsCount;
      if (glyph.contours.length > maxContours) maxContours = glyph.contours.length;
      var encoded = encodeGlyph(glyph);
      for (var eb = 0; eb < encoded.length; eb++) glyfBytes.push(encoded[eb]);
      while (glyfBytes.length % 4 !== 0) glyfBytes.push(0);
    }
    locaOffsets.push(glyfBytes.length);
    var locaBytes = [];
    for (var l = 0; l < locaOffsets.length; l++) pushU32(locaBytes, locaOffsets[l]);

    // hmtx
    var hmtxBytes = [];
    for (var h = 0; h < glyphs.length; h++) {
      pushU16(hmtxBytes, glyphs[h].advanceWidth & 0xFFFF);
      pushI16(hmtxBytes, glyphs[h].lsb);
    }

    // global metrics
    var globalMinX = 0, globalMinY = 0, globalMaxX = 0, globalMaxY = 0;
    var firstBounds = true;
    for (var b = 0; b < glyphs.length; b++) {
      if (!glyphs[b].contours.length) continue;
      var gb = glyphs[b];
      if (firstBounds) {
        globalMinX = gb.xMin; globalMinY = gb.yMin; globalMaxX = gb.xMax; globalMaxY = gb.yMax;
        firstBounds = false;
      } else {
        if (gb.xMin < globalMinX) globalMinX = gb.xMin;
        if (gb.yMin < globalMinY) globalMinY = gb.yMin;
        if (gb.xMax > globalMaxX) globalMaxX = gb.xMax;
        if (gb.yMax > globalMaxY) globalMaxY = gb.yMax;
      }
    }
    if (firstBounds) { globalMinX = 0; globalMinY = DESCENDER; globalMaxX = 1000; globalMaxY = ASCENDER; }
    globalMinY = Math.min(globalMinY, DESCENDER);
    globalMaxY = Math.max(globalMaxY, ASCENDER);

    var advanceWidthMax = 0;
    var minLSB = 32767;
    var minRSB = 32767;
    var xMaxExtent = -32768;
    for (var hm = 0; hm < glyphs.length; hm++) {
      var gh = glyphs[hm];
      if (gh.advanceWidth > advanceWidthMax) advanceWidthMax = gh.advanceWidth;
      var lsb = gh.lsb;
      var rsb = gh.advanceWidth - gh.xMax;
      if (lsb < minLSB) minLSB = lsb;
      if (rsb < minRSB) minRSB = rsb;
      var ext = gh.xMax;
      if (ext > xMaxExtent) xMaxExtent = ext;
    }
    if (minLSB === 32767) minLSB = 0;
    if (minRSB === 32767) minRSB = 0;
    if (xMaxExtent === -32768) xMaxExtent = 0;

    // cmap
    var cmapBytes = buildCmap(mapped);
    var minCp = 32, maxCp = 32;
    for (var cpI = 0; cpI < mapped.length; cpI++) {
      if (mapped[cpI][0] < minCp) minCp = mapped[cpI][0];
      if (mapped[cpI][0] > maxCp) maxCp = mapped[cpI][0];
    }

    // hhea
    var hheaBytes = [];
    pushU32(hheaBytes, 0x00010000);
    pushI16(hheaBytes, ASCENDER);
    pushI16(hheaBytes, DESCENDER);
    pushI16(hheaBytes, 100); // lineGap
    pushU16(hheaBytes, advanceWidthMax);
    pushI16(hheaBytes, minLSB);
    pushI16(hheaBytes, minRSB);
    pushI16(hheaBytes, xMaxExtent);
    pushI16(hheaBytes, 1); // caretSlopeRise
    pushI16(hheaBytes, 0); // caretSlopeRun
    pushI16(hheaBytes, 0); // caretOffset
    pushI16(hheaBytes, 0);
    pushI16(hheaBytes, 0);
    pushI16(hheaBytes, 0);
    pushI16(hheaBytes, 0);
    pushI16(hheaBytes, 0); // metricDataFormat
    pushU16(hheaBytes, numGlyphs); // numberOfHMetrics

    // maxp
    var maxpBytes = [];
    pushU32(maxpBytes, 0x00010000);
    pushU16(maxpBytes, numGlyphs);
    pushU16(maxpBytes, maxPoints);
    pushU16(maxpBytes, maxContours);
    pushU16(maxpBytes, 0); // maxCompositePoints
    pushU16(maxpBytes, 0); // maxCompositeContours
    pushU16(maxpBytes, 2); // maxZones
    pushU16(maxpBytes, 0); // maxTwilightPoints
    pushU16(maxpBytes, 0); // maxStorage
    pushU16(maxpBytes, 0); // maxFunctionDefs
    pushU16(maxpBytes, 0); // maxInstructionDefs
    pushU16(maxpBytes, 0); // maxStackElements
    pushU16(maxpBytes, 0); // maxSizeOfInstructions
    pushU16(maxpBytes, 0); // maxComponentElements
    pushU16(maxpBytes, 0); // maxComponentDepth

    // head (created / modified seconds since 1904-01-01)
    var macEpoch = Math.floor(Date.now() / 1000) + 2082844800;
    var headBytes = [];
    pushU32(headBytes, 0x00010000);
    pushU32(headBytes, 0x00010000);
    pushU32(headBytes, 0); // checkSumAdjustment placeholder
    pushU32(headBytes, 0x5F0F3CF5);
    pushU16(headBytes, 0x000B);
    pushU16(headBytes, UNITS_PER_EM);
    pushU64(headBytes, macEpoch);
    pushU64(headBytes, macEpoch);
    pushI16(headBytes, globalMinX);
    pushI16(headBytes, globalMinY);
    pushI16(headBytes, globalMaxX);
    pushI16(headBytes, globalMaxY);
    pushU16(headBytes, 0); // macStyle
    pushU16(headBytes, 8); // lowestRecPPEM
    pushI16(headBytes, 2); // fontDirectionHint
    pushI16(headBytes, 1); // indexToLocFormat (long)
    pushI16(headBytes, 0); // glyphDataFormat

    // OS/2 version 3 (96 bytes)
    var os2Bytes = [];
    var avgAdv = 0;
    var advCount = 0;
    for (var av = 2; av < glyphs.length; av++) {
      avgAdv += glyphs[av].advanceWidth;
      advCount++;
    }
    avgAdv = advCount ? Math.round(avgAdv / advCount) : 500;
    pushU16(os2Bytes, 3); // version
    pushI16(os2Bytes, avgAdv);
    pushU16(os2Bytes, 400); // usWeightClass
    pushU16(os2Bytes, 5); // usWidthClass
    pushU16(os2Bytes, 0); // fsType
    pushI16(os2Bytes, 650); // ySubscriptXSize
    pushI16(os2Bytes, 600); // ySubscriptYSize
    pushI16(os2Bytes, 0); // ySubscriptXOffset
    pushI16(os2Bytes, 75); // ySubscriptYOffset
    pushI16(os2Bytes, 650); // ySuperscriptXSize
    pushI16(os2Bytes, 600); // ySuperscriptYSize
    pushI16(os2Bytes, 0); // ySuperscriptXOffset
    pushI16(os2Bytes, 350); // ySuperscriptYOffset
    pushI16(os2Bytes, 50); // yStrikeoutSize
    pushI16(os2Bytes, 250); // yStrikeoutPosition
    pushI16(os2Bytes, 0); // sFamilyClass
    for (var pan = 0; pan < 10; pan++) os2Bytes.push(0); // panose
    pushU32(os2Bytes, 0x00000001); // ulUnicodeRange1 (Basic Latin)
    pushU32(os2Bytes, 0); // ulUnicodeRange2
    pushU32(os2Bytes, 0); // ulUnicodeRange3
    pushU32(os2Bytes, 0); // ulUnicodeRange4
    pushTag(os2Bytes, "JENO"); // achVendID
    pushU16(os2Bytes, 0x0040); // fsSelection regular
    pushU16(os2Bytes, minCp);
    pushU16(os2Bytes, maxCp);
    pushI16(os2Bytes, ASCENDER);
    pushI16(os2Bytes, DESCENDER);
    pushI16(os2Bytes, 100);
    pushU16(os2Bytes, Math.max(ASCENDER, globalMaxY));
    pushU16(os2Bytes, Math.max(-DESCENDER, -globalMinY));
    pushU32(os2Bytes, 1); // ulCodePageRange1 Latin 1
    pushU32(os2Bytes, 0); // ulCodePageRange2
    pushI16(os2Bytes, 400); // sxHeight
    pushI16(os2Bytes, 650); // sCapHeight
    pushU16(os2Bytes, 0); // usDefaultChar
    pushU16(os2Bytes, 32); // usBreakChar
    pushU16(os2Bytes, 1); // usMaxContext
    if (os2Bytes.length !== 96) {
      throw new Error("Internal OS/2 table length mismatch: " + os2Bytes.length);
    }

    // post version 3.0 (32 bytes)
    var postBytes = [];
    pushU32(postBytes, 0x00030000);
    pushI32(postBytes, 0); // italicAngle
    pushI16(postBytes, -100); // underlinePosition
    pushI16(postBytes, 50); // underlineThickness
    pushU32(postBytes, 0); // isFixedPitch
    pushU32(postBytes, 0); // minMemType42
    pushU32(postBytes, 0); // maxMemType42
    pushU32(postBytes, 0); // minMemType1
    pushU32(postBytes, 0); // maxMemType1

    var nameBytes = buildNameTable(
      "Jen-On Handwriting",
      "Regular",
      "JenOnHandwriting-1.0",
      "Jen-On Handwriting Regular",
      "Version 1.0",
      "JenOnHandwriting"
    );

    var tableList = [
      { tag: "OS/2", data: os2Bytes },
      { tag: "cmap", data: cmapBytes },
      { tag: "glyf", data: glyfBytes },
      { tag: "head", data: headBytes },
      { tag: "hhea", data: hheaBytes },
      { tag: "hmtx", data: hmtxBytes },
      { tag: "loca", data: locaBytes },
      { tag: "maxp", data: maxpBytes },
      { tag: "name", data: nameBytes },
      { tag: "post", data: postBytes }
    ].sort(function (x, y) { return x.tag < y.tag ? -1 : x.tag > y.tag ? 1 : 0; });

    for (var t = 0; t < tableList.length; t++) {
      tableList[t].checksum = byteChecksum(tableList[t].data);
    }

    // Equivalent sfnt size and checksum adjustment (computed with head
    // checkSumAdjustment = 0, as required by OpenType).
    var sfntSize = 12 + 16 * tableList.length;
    var dataOffset = 12 + 16 * tableList.length;
    var sfntDir = [];
    for (var q = 0; q < tableList.length; q++) {
      var tab = tableList[q];
      pushTag(sfntDir, tab.tag);
      pushU32(sfntDir, tab.checksum);
      pushU32(sfntDir, dataOffset);
      pushU32(sfntDir, tab.data.length);
      dataOffset += align4(tab.data.length);
      sfntSize += align4(tab.data.length);
    }
    var numTables = tableList.length;
    var sfntEntrySelector = Math.floor(Math.log(numTables) / Math.LN2);
    var sfntSearchRange = 16 * Math.pow(2, sfntEntrySelector);
    var sfntHeader = [];
    pushU32(sfntHeader, 0x00010000);
    pushU16(sfntHeader, numTables);
    pushU16(sfntHeader, sfntSearchRange);
    pushU16(sfntHeader, sfntEntrySelector);
    pushU16(sfntHeader, numTables * 16 - sfntSearchRange);
    var totalSum = byteChecksum(sfntHeader);
    totalSum = (totalSum + byteChecksum(sfntDir)) >>> 0;
    for (var s = 0; s < tableList.length; s++) {
      totalSum = (totalSum + tableList[s].checksum) >>> 0;
    }
    var adjustment = (0xB1B0AFBA - totalSum) >>> 0;
    // head: checkSumAdjustment is at byte offset 8 (after version+revision).
    headBytes[8] = (adjustment >>> 24) & 0xFF;
    headBytes[9] = (adjustment >>> 16) & 0xFF;
    headBytes[10] = (adjustment >>> 8) & 0xFF;
    headBytes[11] = adjustment & 0xFF;

    // WOFF 1.0 container (uncompressed tables)
    var headerSize = 44;
    var woffDataStart = align4(headerSize + 20 * numTables);
    var currentOffset = woffDataStart;
    var dirBytes = [];
    var dataChunks = [];
    var totalLength = woffDataStart;
    for (var w = 0; w < tableList.length; w++) {
      var wt = tableList[w];
      pushTag(dirBytes, wt.tag);
      pushU32(dirBytes, currentOffset);
      pushU32(dirBytes, wt.data.length); // compLength == origLength
      pushU32(dirBytes, wt.data.length);
      pushU32(dirBytes, wt.checksum);
      var chunk = new Uint8Array(align4(wt.data.length));
      for (var d = 0; d < wt.data.length; d++) chunk[d] = wt.data[d];
      dataChunks.push(chunk);
      currentOffset += chunk.length;
      totalLength += chunk.length;
    }

    var out = [];
    pushU32(out, 0x774F4646); // 'wOFF'
    pushU32(out, 0x00010000); // TrueType flavor
    pushU32(out, totalLength);
    pushU16(out, numTables);
    pushU16(out, 0); // reserved
    pushU32(out, sfntSize);
    pushU16(out, 1); // majorVersion
    pushU16(out, 0); // minorVersion
    pushU32(out, 0); // metaOffset
    pushU32(out, 0); // metaLength
    pushU32(out, 0); // metaOrigLength
    pushU32(out, 0); // privOffset
    pushU32(out, 0); // privLength
    for (var db = 0; db < dirBytes.length; db++) out.push(dirBytes[db]);
    while (out.length < woffDataStart) out.push(0);
    for (var dc = 0; dc < dataChunks.length; dc++) {
      var dataChunk = dataChunks[dc];
      for (var bIdx = 0; bIdx < dataChunk.length; bIdx++) out.push(dataChunk[bIdx]);
    }
    if (out.length !== totalLength) {
      throw new Error("Internal WOFF length mismatch: " + out.length + " vs " + totalLength);
    }
    var bytes = new Uint8Array(out);
    return {
      bytes: bytes,
      blob: new Blob([bytes], { type: "font/woff" }),
      size: bytes.length,
      glyphCount: numGlyphs,
      drawnCount: drawnCount,
      cmapCount: mapped.length
    };
  }

  global.JenWoffBuilder = {
    CHARSETS: CHARSETS,
    ALL_CHARS: ALL_CHARS,
    UNITS_PER_EM: UNITS_PER_EM,
    ASCENDER: ASCENDER,
    DESCENDER: DESCENDER,
    BASELINE_NORM: BASELINE_NORM,
    build: buildFont
  };
})(window);
