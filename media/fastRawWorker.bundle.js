"use strict";
(() => {
  // media/modules/finite-range.ts
  var EMPTY = () => ({ min: Infinity, max: -Infinity });
  function rangeUint8(raster, nodata) {
    let lo = 255, hi = 0;
    if (nodata === void 0) {
      for (let base = 0; base < raster.length; base += 32768) {
        const end = Math.min(raster.length, base + 32768);
        for (let j = base; j < end; j++) {
          const v = raster[j];
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
        if (lo === 0 && hi === 255) {
          break;
        }
      }
    } else {
      for (let j = 0; j < raster.length; j++) {
        const v = raster[j];
        if (v === nodata) {
          continue;
        }
        if (v < lo) {
          lo = v;
        }
        if (v > hi) {
          hi = v;
        }
      }
    }
    return lo > hi ? EMPTY() : { min: lo, max: hi };
  }
  function rangeUint16(raster, nodata) {
    let lo = 65535, hi = 0;
    if (nodata === void 0) {
      for (let base = 0; base < raster.length; base += 32768) {
        const end = Math.min(raster.length, base + 32768);
        for (let j = base; j < end; j++) {
          const v = raster[j];
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
        if (lo === 0 && hi === 65535) {
          break;
        }
      }
    } else {
      for (let j = 0; j < raster.length; j++) {
        const v = raster[j];
        if (v === nodata) {
          continue;
        }
        if (v < lo) {
          lo = v;
        }
        if (v > hi) {
          hi = v;
        }
      }
    }
    return lo > hi ? EMPTY() : { min: lo, max: hi };
  }
  function rangeFloat32(raster, nodata) {
    let lo = Infinity, hi = -Infinity;
    const skip = nodata === void 0 ? NaN : nodata;
    for (let j = 0; j < raster.length; j++) {
      const v = raster[j];
      if (v - v === 0 && v !== skip) {
        if (v < lo) {
          lo = v;
        }
        if (v > hi) {
          hi = v;
        }
      }
    }
    return { min: lo, max: hi };
  }
  function rangeGeneric(raster, nodata) {
    let lo = Infinity, hi = -Infinity;
    for (let j = 0; j < raster.length; j++) {
      const v = raster[j];
      if (v === v && v !== Infinity && v !== -Infinity && v !== nodata) {
        if (v < lo) {
          lo = v;
        }
        if (v > hi) {
          hi = v;
        }
      }
    }
    return { min: lo, max: hi };
  }
  function finiteRange(raster, nodata) {
    if (raster instanceof Uint16Array) {
      return rangeUint16(raster, nodata);
    }
    if (raster instanceof Uint8Array || raster instanceof Uint8ClampedArray) {
      return rangeUint8(raster, nodata);
    }
    if (raster instanceof Float32Array) {
      return rangeFloat32(raster, nodata);
    }
    return rangeGeneric(raster, nodata);
  }

  // media/modules/fast-raw-decoders.ts
  var IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  function isWhitespace(byte) {
    return byte === 9 || byte === 10 || byte === 13 || byte === 32;
  }
  function netpbmTokens(bytes) {
    const tokens = [];
    let offset = 0;
    while (tokens.length < 4) {
      while (offset < bytes.length) {
        if (bytes[offset] === 35) {
          while (offset < bytes.length && bytes[offset] !== 10 && bytes[offset] !== 13) offset++;
        } else if (isWhitespace(bytes[offset])) offset++;
        else break;
      }
      const start = offset;
      while (offset < bytes.length && !isWhitespace(bytes[offset]) && bytes[offset] !== 35) offset++;
      if (start === offset) throw new Error("Invalid NetPBM header");
      tokens.push(String.fromCharCode(...bytes.subarray(start, offset)));
    }
    if (bytes[offset] === 13 && bytes[offset + 1] === 10) offset += 2;
    else if (isWhitespace(bytes[offset])) offset++;
    else return null;
    return { tokens, rasterOffset: offset };
  }
  function decodeBinaryNetpbmFast(buffer) {
    if (!IS_LITTLE_ENDIAN) return null;
    const started = performance.now();
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 2 || bytes[0] !== 80 || bytes[1] !== 53 && bytes[1] !== 54) return null;
    const header = netpbmTokens(bytes);
    if (!header) return null;
    const { tokens, rasterOffset } = header;
    const [magic, widthText, heightText, maxText] = tokens;
    if (magic !== "P5" && magic !== "P6") return null;
    const width = Number(widthText), height = Number(heightText), maxval = Number(maxText);
    const channels = magic === "P6" ? 3 : 1;
    if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 || !Number.isInteger(maxval) || maxval < 1 || maxval > 65535) throw new Error("Invalid NetPBM dimensions or maxval");
    const samples = width * height * channels;
    const bytesPerSample = maxval > 255 ? 2 : 1;
    const rasterBytes = samples * bytesPerSample;
    if (!Number.isSafeInteger(rasterBytes) || rasterOffset + rasterBytes > buffer.byteLength) {
      throw new Error("Insufficient data for binary PPM/PGM");
    }
    let data;
    if (bytesPerSample === 1) {
      data = bytes.subarray(rasterOffset, rasterOffset + rasterBytes);
    } else {
      const aligned = rasterOffset % 4 === 0 ? rasterOffset : 0;
      if (aligned === 0) {
        bytes.copyWithin(0, rasterOffset, rasterOffset + rasterBytes);
      }
      const pairs = new Uint32Array(buffer, aligned, Math.floor(rasterBytes / 4));
      for (let i2 = 0; i2 < pairs.length; i2++) {
        const value = pairs[i2];
        pairs[i2] = (value & 16711935) << 8 | (value & 4278255360) >>> 8;
      }
      data = new Uint16Array(buffer, aligned, samples);
      if ((samples & 1) !== 0) {
        const i2 = samples - 1;
        const value = data[i2];
        data[i2] = (value & 255) << 8 | value >>> 8;
      }
    }
    return {
      width,
      height,
      channels,
      data,
      numericDomain: {
        bitsPerSample: maxval > 255 ? 16 : 8,
        sampleFormat: 1,
        typeMin: 0,
        typeMax: maxval,
        sourceNumericType: maxval > 255 ? "uint16" : "uint8"
      },
      stats: void 0,
      formatLabel: magic === "P6" ? "PPM (Binary)" : "PGM (Binary)",
      decodedWith: "javascript-zero-copy (worker)",
      decodeTimings: [{ name: "decode-ppm-js-zero-copy", durationMs: performance.now() - started }]
    };
  }
  function parseNpyHeader(buffer) {
    const view = new DataView(buffer);
    if (buffer.byteLength < 10 || view.getUint32(0, false) !== 2471384397 || view.getUint16(4, false) !== 20569) {
      throw new Error("Invalid NPY file");
    }
    const major = view.getUint8(6);
    if (major !== 1 && major !== 2) return null;
    const headerStart = major === 1 ? 10 : 12;
    if (buffer.byteLength < headerStart) return null;
    const headerLength = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
    if (headerStart + headerLength > buffer.byteLength) throw new Error("Invalid NPY file");
    const header = new TextDecoder("latin1").decode(new Uint8Array(buffer, headerStart, headerLength));
    const dtype = /'descr':\s*'([^']+)'/.exec(header)?.[1];
    const shape = /'shape':\s*\(([^)]+)\)/.exec(header)?.[1].split(",").map((value) => value.trim()).filter(Boolean).map((value) => /^\d+$/.test(value) ? Number(value) : NaN);
    if (!dtype || !shape || !shape.every((value) => Number.isSafeInteger(value) && value >= 0)) throw new Error("Invalid NPY header");
    if (!/'fortran_order':\s*False\b/.test(header)) return null;
    return { dtype, shape, dataOffset: headerStart + headerLength };
  }
  function finiteRange2(data, stride, scanned) {
    let min = Infinity, max = -Infinity, nonFinite = 0;
    const flat = stride === scanned;
    const end = flat ? data.length : Math.floor(data.length / stride) * stride;
    if (flat) {
      for (let i2 = 0; i2 < end; i2++) {
        const value = data[i2];
        if (!Number.isFinite(value)) {
          nonFinite++;
          continue;
        }
        if (value < min) min = value;
        if (value > max) max = value;
      }
    } else {
      for (let base = 0; base < end; base += stride) {
        for (let channel = 0; channel < scanned; channel++) {
          const value = data[base + channel];
          if (!Number.isFinite(value)) {
            nonFinite++;
            continue;
          }
          if (value < min) min = value;
          if (value > max) max = value;
        }
      }
    }
    const scannedSamples = flat ? end : end / stride * scanned;
    return { min, max, validCount: scannedSamples - nonFinite, nonFiniteCount: nonFinite };
  }
  function decodeNativeNpyFast(buffer, statsMode = true, datasetMode = false) {
    if (!IS_LITTLE_ENDIAN) return null;
    const started = performance.now();
    if (buffer.byteLength < 6 || new Uint8Array(buffer, 0, 6)[0] !== 147) return null;
    const parsed = parseNpyHeader(buffer);
    if (!parsed || parsed.shape.length !== 2 && parsed.shape.length !== 3) return null;
    const { shape, dtype, dataOffset } = parsed;
    if (datasetMode && (shape.length !== 2 || shape.some((d) => d === 0))) return null;
    const [height, width, shapeChannels = 1] = shape;
    if (shapeChannels !== 1 && shapeChannels !== 3 && shapeChannels !== 4) return null;
    const Carrier = dtype === "<f4" || dtype === "=f4" ? Float32Array : datasetMode && ["|u1", "<u1", "=u1"].includes(dtype) ? Uint8Array : datasetMode && (dtype === "<u2" || dtype === "=u2") ? Uint16Array : null;
    if (!Carrier) return null;
    const samples = width * height * shapeChannels;
    const size = Carrier.BYTES_PER_ELEMENT;
    if (!Number.isSafeInteger(samples) || dataOffset % size || dataOffset + samples * size > buffer.byteLength) return null;
    const data = new Carrier(buffer, dataOffset, samples);
    const computeStats = typeof statsMode === "boolean" ? statsMode : data instanceof Float32Array ? statsMode.float : statsMode.uint;
    let stats;
    let validCount, nonFiniteCount;
    if (computeStats && data instanceof Float32Array) {
      const range = finiteRange2(data, shapeChannels, shapeChannels >= 3 ? 3 : 1);
      stats = { min: range.min, max: range.max };
      validCount = range.validCount;
      nonFiniteCount = range.nonFiniteCount;
    } else if (computeStats) {
      stats = finiteRange(data);
      validCount = samples;
      nonFiniteCount = 0;
    }
    return {
      width,
      height,
      channels: shapeChannels,
      data,
      // Keep the same metadata as NumpyDataset, even when the source
      // returns with the samples and no worker retains a dataset handle.
      metadata: datasetMode ? {
        dtype,
        shape,
        array: "array",
        fortranOrder: false,
        arrays: [{ name: "array", shape, dtype }],
        selectors: [],
        selectorResets: { Array: ["Layout"] },
        selectedIndices: { Array: 0, Layout: 0 }
      } : { dtype },
      sourceRetained: false,
      formatLabel: "NumPy",
      numericDomain: {
        bitsPerSample: size * 8,
        sampleFormat: size === 4 ? 3 : 1,
        typeMin: 0,
        typeMax: size === 4 ? 1 : size === 2 ? 65535 : 255,
        sourceNumericType: size === 4 ? "float32" : size === 2 ? "uint16" : "uint8"
      },
      stats,
      validCount,
      nonFiniteCount,
      decodedWith: "javascript-zero-copy (worker)",
      decodeTimings: [{ name: "decode-npy-js-zero-copy", durationMs: performance.now() - started }]
    };
  }
  function readPfmLine(bytes, state) {
    while (state.offset < bytes.length && (bytes[state.offset] === 10 || bytes[state.offset] === 13)) state.offset++;
    const start = state.offset;
    while (state.offset < bytes.length && bytes[state.offset] !== 10 && bytes[state.offset] !== 13) state.offset++;
    let end = state.offset;
    while (end > start && (bytes[end - 1] === 9 || bytes[end - 1] === 32)) end--;
    const line = new TextDecoder("latin1").decode(bytes.subarray(start, end)).trim();
    if (bytes[state.offset] === 13 && bytes[state.offset + 1] === 10) state.offset += 2;
    else if (state.offset < bytes.length) state.offset++;
    return line;
  }
  function decodeNativePfmFast(buffer) {
    if (!IS_LITTLE_ENDIAN) return null;
    const started = performance.now();
    const bytes = new Uint8Array(buffer);
    const state = { offset: 0 };
    let magic = readPfmLine(bytes, state);
    while (!magic && state.offset < bytes.length) magic = readPfmLine(bytes, state);
    if (magic !== "PF" && magic !== "Pf") return null;
    let dimensions = readPfmLine(bytes, state);
    while ((!dimensions || dimensions.startsWith("#")) && state.offset < bytes.length) dimensions = readPfmLine(bytes, state);
    const match = /^(\d+)\s+(\d+)$/.exec(dimensions);
    if (!match) return null;
    const width = Number(match[1]), height = Number(match[2]);
    let scaleLine = readPfmLine(bytes, state);
    while ((!scaleLine || scaleLine.startsWith("#")) && state.offset < bytes.length) scaleLine = readPfmLine(bytes, state);
    const scale = Number(scaleLine);
    if (!Number.isFinite(scale) || scale >= 0) return null;
    const channels = magic === "PF" ? 3 : 1;
    const samples = width * height * channels;
    const rasterBytes = samples * 4;
    if (!Number.isSafeInteger(samples) || width < 1 || height < 1 || state.offset + rasterBytes > bytes.length) return null;
    const aligned = state.offset % 4 === 0 ? state.offset : 0;
    if (!aligned) {
      bytes.copyWithin(0, state.offset, state.offset + rasterBytes);
    }
    const words = new Uint32Array(buffer, aligned, samples);
    const stride = width * channels;
    for (let top = 0, bottom = samples - stride; top < bottom; top += stride, bottom -= stride) {
      for (let x = 0; x < stride; x++) {
        const value = words[top + x];
        words[top + x] = words[bottom + x];
        words[bottom + x] = value;
      }
    }
    return {
      width,
      height,
      channels,
      data: new Float32Array(buffer, aligned, samples),
      numericDomain: { bitsPerSample: 32, sampleFormat: 3, typeMin: 0, typeMax: 1, sourceNumericType: "float32" },
      stats: void 0,
      formatLabel: "",
      decodedWith: "javascript-zero-copy (worker)",
      decodeTimings: [{ name: "decode-pfm-js-zero-copy", durationMs: performance.now() - started }]
    };
  }

  // node_modules/tga-js/dist/esm/tga.js
  var e = 0;
  var t = 1;
  var a = 3;
  var r = 9;
  var o = 10;
  var i = 11;
  var s = 0;
  var h = 2;
  var n = 3;
  var g = 4;
  var l = 48;
  var tga_default = class {
    _checkHeader() {
      const t2 = this.header;
      if (t2.imageType === e) throw Error("No data");
      if (t2.hasColorMap) {
        if (t2.colorMapLength > 256 || 24 !== t2.colorMapDepth || 1 !== t2.colorMapType) throw Error("Invalid colormap for indexed type");
      } else if (t2.colorMapType) throw Error("Why does the image contain a palette ?");
      if (!t2.width || !t2.height) throw Error("Invalid image size");
      if (8 !== t2.pixelDepth && 16 !== t2.pixelDepth && 24 !== t2.pixelDepth && 32 !== t2.pixelDepth) throw Error('Invalid pixel size "' + t2.pixelDepth + '"');
    }
    _decodeRLE(e2, t2, a2, r2) {
      const o2 = new Uint8Array(r2), i2 = new Uint8Array(a2);
      let s2 = 0;
      for (; s2 < r2; ) {
        const r3 = e2[t2++];
        let h2 = 1 + (127 & r3);
        if (128 & r3) {
          for (let r4 = 0; r4 < a2; ++r4) i2[r4] = e2[t2 + r4];
          t2 += a2;
          for (let e3 = 0; e3 < h2; ++e3) o2.set(i2, s2), s2 += a2;
        } else {
          h2 *= a2;
          for (let a3 = 0; a3 < h2; ++a3) o2[s2 + a3] = e2[t2 + a3];
          s2 += h2, t2 += h2;
        }
      }
      return o2;
    }
    _getImageData8bits(e2, t2, a2, r2, o2, i2, s2, h2, n2, g2) {
      for (let l2 = 0, p = o2; p !== s2; p += i2) for (let o3 = h2; o3 !== g2; o3 += n2, l2++) {
        const i3 = t2[l2];
        e2[4 * (o3 + r2 * p) + 3] = 255, e2[4 * (o3 + r2 * p) + 2] = a2[3 * i3 + 0], e2[4 * (o3 + r2 * p) + 1] = a2[3 * i3 + 1], e2[4 * (o3 + r2 * p) + 0] = a2[3 * i3 + 2];
      }
      return e2;
    }
    _getImageData16bits(e2, t2, a2, r2, o2, i2, s2, h2, n2, g2) {
      for (let a3 = 0, l2 = o2; l2 !== s2; l2 += i2) for (let o3 = h2; o3 !== g2; o3 += n2, a3 += 2) {
        const i3 = t2[a3 + 0] | t2[a3 + 1] << 8;
        e2[4 * (o3 + r2 * l2) + 0] = (31744 & i3) >> 7, e2[4 * (o3 + r2 * l2) + 1] = (992 & i3) >> 2, e2[4 * (o3 + r2 * l2) + 2] = (31 & i3) >> 3, e2[4 * (o3 + r2 * l2) + 3] = 32768 & i3 ? 0 : 255;
      }
      return e2;
    }
    _getImageData24bits(e2, t2, a2, r2, o2, i2, s2, h2, n2, g2) {
      for (let a3 = 0, l2 = o2; l2 !== s2; l2 += i2) for (let o3 = h2; o3 !== g2; o3 += n2, a3 += 3) e2[4 * (o3 + r2 * l2) + 3] = 255, e2[4 * (o3 + r2 * l2) + 2] = t2[a3 + 0], e2[4 * (o3 + r2 * l2) + 1] = t2[a3 + 1], e2[4 * (o3 + r2 * l2) + 0] = t2[a3 + 2];
      return e2;
    }
    _getImageData32bits(e2, t2, a2, r2, o2, i2, s2, h2, n2, g2) {
      for (let a3 = 0, l2 = o2; l2 !== s2; l2 += i2) for (let o3 = h2; o3 !== g2; o3 += n2, a3 += 4) e2[4 * (o3 + r2 * l2) + 2] = t2[a3 + 0], e2[4 * (o3 + r2 * l2) + 1] = t2[a3 + 1], e2[4 * (o3 + r2 * l2) + 0] = t2[a3 + 2], e2[4 * (o3 + r2 * l2) + 3] = t2[a3 + 3];
      return e2;
    }
    _getImageDataGrey8bits(e2, t2, a2, r2, o2, i2, s2, h2, n2, g2) {
      for (let a3 = 0, l2 = o2; l2 !== s2; l2 += i2) for (let o3 = h2; o3 !== g2; o3 += n2, a3++) {
        const i3 = t2[a3];
        e2[4 * (o3 + r2 * l2) + 0] = i3, e2[4 * (o3 + r2 * l2) + 1] = i3, e2[4 * (o3 + r2 * l2) + 2] = i3, e2[4 * (o3 + r2 * l2) + 3] = 255;
      }
      return e2;
    }
    _getImageDataGrey16bits(e2, t2, a2, r2, o2, i2, s2, h2, n2, g2) {
      for (let a3 = 0, l2 = o2; l2 !== s2; l2 += i2) for (let o3 = h2; o3 !== g2; o3 += n2, a3 += 2) e2[4 * (o3 + r2 * l2) + 0] = t2[a3 + 0], e2[4 * (o3 + r2 * l2) + 1] = t2[a3 + 0], e2[4 * (o3 + r2 * l2) + 2] = t2[a3 + 0], e2[4 * (o3 + r2 * l2) + 3] = t2[a3 + 1];
      return e2;
    }
    open(e2, t2) {
      const a2 = new XMLHttpRequest();
      a2.responseType = "arraybuffer", a2.open("GET", e2, true), a2.onload = (() => {
        200 === a2.status && (this.load(new Uint8Array(a2.response)), t2 && t2());
      }), a2.send(null);
    }
    load(e2) {
      let s2 = 0;
      if (e2.length < 18) throw Error("Not enough data to contain header");
      const h2 = { idLength: e2[s2++], colorMapType: e2[s2++], imageType: e2[s2++], colorMapIndex: e2[s2++] | e2[s2++] << 8, colorMapLength: e2[s2++] | e2[s2++] << 8, colorMapDepth: e2[s2++], offsetX: e2[s2++] | e2[s2++] << 8, offsetY: e2[s2++] | e2[s2++] << 8, width: e2[s2++] | e2[s2++] << 8, height: e2[s2++] | e2[s2++] << 8, pixelDepth: e2[s2++], flags: e2[s2++] };
      if (h2.hasEncoding = h2.imageType === r || h2.imageType === o || h2.imageType === i, h2.hasColorMap = h2.imageType === r || h2.imageType === t, h2.isGreyColor = h2.imageType === i || h2.imageType === a, this.header = h2, this._checkHeader(), (s2 += h2.idLength) >= e2.length) throw Error("No data");
      if (h2.hasColorMap) {
        const t2 = h2.colorMapLength * (h2.colorMapDepth >> 3);
        this.palette = e2.subarray(s2, s2 + t2), s2 += t2;
      }
      const n2 = h2.pixelDepth >> 3, g2 = h2.width * h2.height, l2 = g2 * n2;
      h2.hasEncoding ? this.imageData = this._decodeRLE(e2, s2, n2, l2) : this.imageData = e2.subarray(s2, s2 + (h2.hasColorMap ? g2 : l2));
    }
    getImageData(e2) {
      const { width: t2, height: a2, flags: r2, pixelDepth: o2, isGreyColor: i2 } = this.header, p = (r2 & l) >> g;
      let c, d, m, f, D, y, u;
      switch (e2 || (e2 = document ? document.createElement("canvas").getContext("2d").createImageData(t2, a2) : { width: t2, height: a2, data: new Uint8ClampedArray(t2 * a2 * 4) }), p === h || p === n ? (f = 0, D = 1, y = a2) : (f = a2 - 1, D = -1, y = -1), p === h || p === s ? (c = 0, d = 1, m = t2) : (c = t2 - 1, d = -1, m = -1), o2) {
        case 8:
          u = i2 ? this._getImageDataGrey8bits : this._getImageData8bits;
          break;
        case 16:
          u = i2 ? this._getImageDataGrey16bits : this._getImageData16bits;
          break;
        case 24:
          u = this._getImageData24bits;
          break;
        case 32:
          u = this._getImageData32bits;
      }
      return u.call(this, e2.data, this.imageData, this.palette, t2, f, D, y, c, d, m), e2;
    }
    getCanvas() {
      const { width: e2, height: t2 } = this.header, a2 = document.createElement("canvas"), r2 = a2.getContext("2d"), o2 = r2.createImageData(e2, t2);
      return a2.width = e2, a2.height = t2, r2.putImageData(this.getImageData(o2), 0, 0), a2;
    }
    getDataURL(e2) {
      return this.getCanvas().toDataURL(e2 || "image/png");
    }
  };

  // media/modules/tga-fast.ts
  var LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  function expandTgaPixels(header, pixels, out) {
    const { width, height, pixelDepth, isGreyColor, hasColorMap } = header;
    const origin = (header.flags & 48) >> 4;
    if (!LITTLE_ENDIAN || hasColorMap || origin === 1 || origin === 3) {
      return false;
    }
    const bytes = pixelDepth >> 3;
    const supported = isGreyColor ? pixelDepth === 8 : pixelDepth === 24 || pixelDepth === 32;
    if (!supported || out.length !== width * height * 4 || out.byteOffset % 4 !== 0) {
      return false;
    }
    const rowBytes = width * bytes;
    if (pixels.length < rowBytes * height) {
      return false;
    }
    const words = new Uint32Array(out.buffer, out.byteOffset, width * height);
    const view = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
    const topDown = origin === 2;
    for (let row = 0; row < height; row++) {
      const y = topDown ? row : height - 1 - row;
      let source = row * rowBytes;
      let target = y * width;
      const end = target + width;
      if (pixelDepth === 24) {
        const end4 = target + (width & ~3);
        for (; target < end4; target += 4, source += 12) {
          const w0 = view.getUint32(source, true), w1 = view.getUint32(source + 4, true), w2 = view.getUint32(source + 8, true);
          words[target] = 4278190080 | (w0 & 255) << 16 | w0 & 65280 | w0 >>> 16 & 255;
          words[target + 1] = 4278190080 | w0 >>> 24 << 16 | (w1 & 255) << 8 | w1 >>> 8 & 255;
          words[target + 2] = 4278190080 | (w1 >>> 16 & 255) << 16 | w1 >>> 24 << 8 | w2 & 255;
          words[target + 3] = 4278190080 | (w2 & 65280) << 8 | w2 >>> 8 & 65280 | w2 >>> 24;
        }
        for (; target < end; target++, source += 3) {
          words[target] = 4278190080 | pixels[source] << 16 | pixels[source + 1] << 8 | pixels[source + 2];
        }
      } else if (pixelDepth === 32) {
        for (; target < end; target++, source += 4) {
          const bgra = view.getUint32(source, true);
          words[target] = bgra & 4278255360 | (bgra & 255) << 16 | bgra >>> 16 & 255;
        }
      } else {
        for (; target < end; target++, source++) {
          words[target] = 4278190080 | pixels[source] * 65793;
        }
      }
    }
    return true;
  }
  function decodeTga(buffer) {
    const tga = new tga_default();
    tga.load(new Uint8Array(buffer));
    const { width, height, pixelDepth, isGreyColor, hasEncoding } = tga.header;
    const data = new Uint8ClampedArray(width * height * 4);
    if (!expandTgaPixels(tga.header, tga.imageData, data)) {
      tga.getImageData({ width, height, data });
    }
    return { width, height, data, originalBitDepth: pixelDepth, originalIsGrey: isGreyColor, hasEncoding };
  }

  // media/fast-raw-worker.ts
  self.onmessage = (event) => {
    const message = event.data;
    if (message.type === "init") {
      self.postMessage({ type: "ready" });
      return;
    }
    const { id, format, buffer, options } = message;
    try {
      if (format === "tga") {
        const result2 = decodeTga(buffer);
        self.postMessage({ id, ok: true, result: result2 }, [result2.data.buffer]);
        return;
      }
      const result = format === "ppm" ? decodeBinaryNetpbmFast(buffer) : format === "npy" ? decodeNativeNpyFast(buffer, options?.computeStats ?? true, options?.numpyDataset === true) : format === "pfm" ? decodeNativePfmFast(buffer) : null;
      if (!result) {
        self.postMessage({ id, ok: false, error: "fast path unsupported", buffer }, [buffer]);
        return;
      }
      self.postMessage({ id, ok: true, result }, [buffer]);
    } catch (error) {
      self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error), buffer }, [buffer]);
    }
  };
})();
/*! Bundled license information:

tga-js/dist/esm/tga.js:
  (**
   * @license tga-js 1.1.1
   * Copyright (c) 2013-2020 Vincent Thibault, Inc.
   * License: MIT
   *)
*/
//# sourceMappingURL=fastRawWorker.bundle.js.map
