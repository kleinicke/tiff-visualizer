"use strict";
(() => {
  // media/modules/npy-header.ts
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
  var NPY_RANGE_MIN_BYTES = 8 * 1024 * 1024;

  // media/modules/swap-samples.ts
  function swapSamples(bytes, width, swap) {
    const chunk = 512 * 1024;
    for (let start = 0; start < bytes.length; start += chunk) {
      swap(bytes.subarray(start, start + chunk), width);
    }
  }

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
  function decodeBinaryNetpbmFast(buffer, swap) {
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
    } else if (swap) {
      const aligned = rasterOffset % 2 === 0 ? rasterOffset : 0;
      if (aligned === 0) bytes.copyWithin(0, rasterOffset, rasterOffset + rasterBytes);
      swapSamples(bytes.subarray(aligned, aligned + rasterBytes), 2, swap);
      data = new Uint16Array(buffer, aligned, samples);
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
      decodeTimings: [{ name: swap && bytesPerSample === 2 ? "decode-ppm-wasm-swap" : "decode-ppm-js-zero-copy", durationMs: performance.now() - started }]
    };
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
  function decodeNativeNpyFast(buffer, statsMode = true, datasetMode = false, scan) {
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
    const scalarScan = computeStats && shapeChannels === 1 ? scan : void 0;
    if (computeStats) {
      const range = scalarScan ? scalarScan(data) : data instanceof Float32Array ? finiteRange2(data, shapeChannels, shapeChannels >= 3 ? 3 : 1) : { ...finiteRange(data), validCount: samples, nonFiniteCount: 0 };
      stats = { min: range.min, max: range.max };
      validCount = range.validCount;
      nonFiniteCount = range.nonFiniteCount;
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
      decodeTimings: [{ name: scalarScan ? "decode-npy-wasm-range" : "decode-npy-js-zero-copy", durationMs: performance.now() - started }]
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

  // media/wasm/tiff-wasm.js
  var wasm;
  var cachedUint8ArrayMemory0 = null;
  function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
      cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
  }
  function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
  }
  var cachedTextDecoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
  cachedTextDecoder.decode();
  var MAX_SAFARI_DECODE_BYTES = 2146435072;
  var numBytesDecoded = 0;
  function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
      cachedTextDecoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
      cachedTextDecoder.decode();
      numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
  }
  function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(ptr, len);
  }
  var cachedUint16ArrayMemory0 = null;
  function getUint16ArrayMemory0() {
    if (cachedUint16ArrayMemory0 === null || cachedUint16ArrayMemory0.byteLength === 0) {
      cachedUint16ArrayMemory0 = new Uint16Array(wasm.memory.buffer);
    }
    return cachedUint16ArrayMemory0;
  }
  function getArrayU16FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint16ArrayMemory0().subarray(ptr / 2, ptr / 2 + len);
  }
  var cachedFloat32ArrayMemory0 = null;
  function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
      cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
  }
  function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
  }
  var WASM_VECTOR_LEN = 0;
  var cachedTextEncoder = new TextEncoder();
  if (!("encodeInto" in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function(arg, view) {
      const buf = cachedTextEncoder.encode(arg);
      view.set(buf);
      return {
        read: arg.length,
        written: buf.length
      };
    };
  }
  function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === void 0) {
      const buf = cachedTextEncoder.encode(arg);
      const ptr2 = malloc(buf.length, 1) >>> 0;
      getUint8ArrayMemory0().subarray(ptr2, ptr2 + buf.length).set(buf);
      WASM_VECTOR_LEN = buf.length;
      return ptr2;
    }
    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;
    const mem = getUint8ArrayMemory0();
    let offset = 0;
    for (; offset < len; offset++) {
      const code = arg.charCodeAt(offset);
      if (code > 127) break;
      mem[ptr + offset] = code;
    }
    if (offset !== len) {
      if (offset !== 0) {
        arg = arg.slice(offset);
      }
      ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
      const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
      const ret = cachedTextEncoder.encodeInto(arg, view);
      offset += ret.written;
      ptr = realloc(ptr, len, offset, 1) >>> 0;
    }
    WASM_VECTOR_LEN = offset;
    return ptr;
  }
  var cachedDataViewMemory0 = null;
  function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || cachedDataViewMemory0.buffer.detached === void 0 && cachedDataViewMemory0.buffer !== wasm.memory.buffer) {
      cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
  }
  function passArrayF32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getFloat32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
  }
  var cachedFloat64ArrayMemory0 = null;
  function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
      cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
  }
  function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
  }
  function scalar_range_f32(data) {
    const ptr0 = passArrayF32ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.scalar_range_f32(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
  }
  function passArray16ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 2, 2) >>> 0;
    getUint16ArrayMemory0().set(arg, ptr / 2);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
  }
  function scalar_range_u16(data) {
    const ptr0 = passArray16ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.scalar_range_u16(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
  }
  function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
  }
  function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
  }
  function scalar_range_u8(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.scalar_range_u8(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
  }
  var cachedUint32ArrayMemory0 = null;
  function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
      cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
  }
  function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
  }
  function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
  }
  function swap_sample_bytes(data, width) {
    var ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    var len0 = WASM_VECTOR_LEN;
    wasm.swap_sample_bytes(ptr0, len0, data, width);
  }
  function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
  }
  var cachedInt32ArrayMemory0 = null;
  function getInt32ArrayMemory0() {
    if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
      cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
    }
    return cachedInt32ArrayMemory0;
  }
  function getArrayI32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
  }
  function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i2 = ptr; i2 < ptr + 4 * len; i2 += 4) {
      result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i2, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
  }
  var DecodedArrayFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_decodedarray_free(ptr >>> 0, 1));
  var DecodedArray = class _DecodedArray {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_DecodedArray.prototype);
      obj.__wbg_ptr = ptr;
      DecodedArrayFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      DecodedArrayFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_decodedarray_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get sample_kind() {
      const ret = wasm.decodedarray_sample_kind(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get valid_count() {
      const ret = wasm.decodedarray_valid_count(this.__wbg_ptr);
      return ret;
    }
    discard_data() {
      wasm.decodedarray_discard_data(this.__wbg_ptr);
    }
    /**
     * @returns {string}
     */
    get format_label() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.decodedarray_format_label(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {string}
     */
    get metadata_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.decodedarray_metadata_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {number}
     */
    get sample_format() {
      const ret = wasm.decodedarray_sample_format(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get bits_per_sample() {
      const ret = wasm.decodedarray_bits_per_sample(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {Uint8Array}
     */
    take_data_as_u8() {
      const ret = wasm.decodedarray_take_data_as_u8(this.__wbg_ptr);
      if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
      }
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
    /**
     * @returns {boolean}
     */
    get can_reuse_source() {
      const ret = wasm.decodedarray_can_reuse_source(this.__wbg_ptr);
      return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get non_finite_count() {
      const ret = wasm.decodedarray_non_finite_count(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {Float32Array}
     */
    take_data_as_f32() {
      const ret = wasm.decodedarray_take_data_as_f32(this.__wbg_ptr);
      if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
      }
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {Uint16Array}
     */
    take_data_as_u16() {
      const ret = wasm.decodedarray_take_data_as_u16(this.__wbg_ptr);
      if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
      }
      var v1 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
      return v1;
    }
    /**
     * @returns {number}
     */
    get source_data_offset() {
      const ret = wasm.decodedarray_source_data_offset(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {string}
     */
    get source_numeric_type() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.decodedarray_source_numeric_type(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @param {Uint8Array} target
     */
    copy_data_as_u8_into(target) {
      const ret = wasm.decodedarray_copy_data_as_u8_into(this.__wbg_ptr, target);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * Consume the decoded carrier while copying it directly into a
     * JavaScript-owned buffer. Unlike returning `Vec<T>`, wasm-bindgen does
     * not allocate a second JS typed array here; callers can reuse the source
     * ArrayBuffer that was already transferred into the decode worker.
     * @param {Float32Array} target
     */
    copy_data_as_f32_into(target) {
      const ret = wasm.decodedarray_copy_data_as_f32_into(this.__wbg_ptr, target);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Uint16Array} target
     */
    copy_data_as_u16_into(target) {
      const ret = wasm.decodedarray_copy_data_as_u16_into(this.__wbg_ptr, target);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.decodedarray_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.decodedarray_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
      const ret = wasm.decodedarray_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get data_len() {
      const ret = wasm.decodedarray_data_len(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get data_max() {
      const ret = wasm.decodedarray_data_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get data_min() {
      const ret = wasm.decodedarray_data_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get type_max() {
      const ret = wasm.decodedarray_type_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get type_min() {
      const ret = wasm.decodedarray_type_min(this.__wbg_ptr);
      return ret;
    }
  };
  if (Symbol.dispose) DecodedArray.prototype[Symbol.dispose] = DecodedArray.prototype.free;
  var DemosaicResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_demosaicresult_free(ptr >>> 0, 1));
  var DemosaicResult = class _DemosaicResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_DemosaicResult.prototype);
      obj.__wbg_ptr = ptr;
      DemosaicResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      DemosaicResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_demosaicresult_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.demosaicresult_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get gain_b() {
      const ret = wasm.demosaicresult_gain_b(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get gain_g() {
      const ret = wasm.demosaicresult_gain_g(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get gain_r() {
      const ret = wasm.demosaicresult_gain_r(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.demosaicresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
      const ret = wasm.demosaicresult_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {Float32Array}
     */
    take_data() {
      const ret = wasm.demosaicresult_take_data(this.__wbg_ptr);
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
  };
  if (Symbol.dispose) DemosaicResult.prototype[Symbol.dispose] = DemosaicResult.prototype.free;
  var ExrResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_exrresult_free(ptr >>> 0, 1));
  var ExrResult = class _ExrResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_ExrResult.prototype);
      obj.__wbg_ptr = ptr;
      ExrResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      ExrResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_exrresult_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.exrresult_all_tags_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {number}
     */
    get timing_pack_ms() {
      const ret = wasm.decodedarray_type_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get timing_read_ms() {
      const ret = wasm.decodedarray_type_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get timing_total_ms() {
      const ret = wasm.decodedarray_data_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {Float32Array}
     */
    take_data_as_f32() {
      const ret = wasm.exrresult_take_data_as_f32(this.__wbg_ptr);
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {string}
     */
    get channel_names_csv() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.exrresult_channel_names_csv(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {string}
     */
    get displayed_channels_csv() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.exrresult_displayed_channels_csv(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.exrresult_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get format() {
      const ret = wasm.decodedarray_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.exrresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
      const ret = wasm.decodedarray_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get data_max() {
      const ret = wasm.decodedarray_non_finite_count(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get data_min() {
      const ret = wasm.decodedarray_data_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get data_type() {
      const ret = wasm.decodedarray_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
  };
  if (Symbol.dispose) ExrResult.prototype[Symbol.dispose] = ExrResult.prototype.free;
  var ExrZipPlanJsFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_exrzipplanjs_free(ptr >>> 0, 1));
  var ExrZipPlanJs = class _ExrZipPlanJs {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_ExrZipPlanJs.prototype);
      obj.__wbg_ptr = ptr;
      ExrZipPlanJsFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      ExrZipPlanJsFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_exrzipplanjs_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    get channel_name() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.exrzipplanjs_channel_name(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.exrzipplanjs_all_tags_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * Each channel's pixel type: 0 u32, 1 half, 2 float.
     * @returns {Uint32Array}
     */
    get channel_kinds() {
      const ret = wasm.exrzipplanjs_channel_kinds(this.__wbg_ptr);
      var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * Every channel, in the file's (block) order.
     * @returns {string[]}
     */
    get channel_names() {
      const ret = wasm.exrzipplanjs_channel_names(this.__wbg_ptr);
      var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {Int32Array}
     */
    get y_coordinates() {
      const ret = wasm.exrzipplanjs_y_coordinates(this.__wbg_ptr);
      var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {string[]}
     */
    get displayed_names() {
      const ret = wasm.exrzipplanjs_displayed_names(this.__wbg_ptr);
      var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * Move the compressed payload into JavaScript without retaining a second
     * copy in the plan object.
     * @returns {Uint8Array}
     */
    take_compressed() {
      const ret = wasm.exrzipplanjs_take_compressed(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.exrzipplanjs_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {Uint32Array}
     */
    get counts() {
      const ret = wasm.exrzipplanjs_counts(this.__wbg_ptr);
      var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {number}
     */
    get data_y() {
      const ret = wasm.exrzipplanjs_data_y(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.exrzipplanjs_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * Each block's start in the planned file; empty when the blocks were
     * joined into `take_compressed` instead.
     * @returns {Uint32Array}
     */
    get offsets() {
      const ret = wasm.exrzipplanjs_offsets(this.__wbg_ptr);
      var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * The displayed channels as indices into `channel_names` (-1: shown as 1.0).
     * @returns {Int32Array}
     */
    get selection() {
      const ret = wasm.exrzipplanjs_selection(this.__wbg_ptr);
      var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
  };
  if (Symbol.dispose) ExrZipPlanJs.prototype[Symbol.dispose] = ExrZipPlanJs.prototype.free;
  var F32RangeResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_f32rangeresult_free(ptr >>> 0, 1));
  var F32RangeResult = class _F32RangeResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_F32RangeResult.prototype);
      obj.__wbg_ptr = ptr;
      F32RangeResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      F32RangeResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_f32rangeresult_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get max() {
      const ret = wasm.decodedarray_type_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
      const ret = wasm.decodedarray_type_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * The samples; moved out, so a second call returns an empty array.
     * @returns {Float32Array}
     */
    take_data() {
      const ret = wasm.f32rangeresult_take_data(this.__wbg_ptr);
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
  };
  if (Symbol.dispose) F32RangeResult.prototype[Symbol.dispose] = F32RangeResult.prototype.free;
  var HdrResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_hdrresult_free(ptr >>> 0, 1));
  var HdrResult = class _HdrResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_HdrResult.prototype);
      obj.__wbg_ptr = ptr;
      HdrResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      HdrResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_hdrresult_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.hdrresult_all_tags_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {Float32Array}
     */
    take_data_as_f32() {
      const ret = wasm.hdrresult_take_data_as_f32(this.__wbg_ptr);
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {Float64Array}
     */
    take_metadata_as_f64() {
      const ret = wasm.hdrresult_take_metadata_as_f64(this.__wbg_ptr);
      var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
      return v1;
    }
    /**
     * @returns {number}
     */
    get channels() {
      const ret = wasm.hdrresult_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
  };
  if (Symbol.dispose) HdrResult.prototype[Symbol.dispose] = HdrResult.prototype.free;
  var HdrScanlinePlanJsFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_hdrscanlineplanjs_free(ptr >>> 0, 1));
  var HdrScanlinePlanJs = class _HdrScanlinePlanJs {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_HdrScanlinePlanJs.prototype);
      obj.__wbg_ptr = ptr;
      HdrScanlinePlanJsFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      HdrScanlinePlanJsFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_hdrscanlineplanjs_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.hdrscanlineplanjs_all_tags_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {number}
     */
    get gamma() {
      const ret = wasm.hdrscanlineplanjs_gamma(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.hdrscanlineplanjs_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.hdrscanlineplanjs_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * `height + 1` scanline start offsets (the last is the end).
     * @returns {Float64Array}
     */
    get offsets() {
      const ret = wasm.hdrscanlineplanjs_offsets(this.__wbg_ptr);
      var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
      return v1;
    }
    /**
     * @returns {number}
     */
    get exposure() {
      const ret = wasm.demosaicresult_gain_b(this.__wbg_ptr);
      return ret;
    }
  };
  if (Symbol.dispose) HdrScanlinePlanJs.prototype[Symbol.dispose] = HdrScanlinePlanJs.prototype.free;
  var HistogramResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_histogramresult_free(ptr >>> 0, 1));
  var HistogramResult = class _HistogramResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_HistogramResult.prototype);
      obj.__wbg_ptr = ptr;
      HistogramResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      HistogramResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_histogramresult_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get non_finite_count() {
      const ret = wasm.hdrscanlineplanjs_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get max() {
      const ret = wasm.decodedarray_type_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
      const ret = wasm.decodedarray_type_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get total() {
      const ret = wasm.histogramresult_total(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {Int32Array}
     */
    get counts() {
      const ret = wasm.histogramresult_counts(this.__wbg_ptr);
      var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
  };
  if (Symbol.dispose) HistogramResult.prototype[Symbol.dispose] = HistogramResult.prototype.free;
  var ImageStatsFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_imagestats_free(ptr >>> 0, 1));
  var ImageStats = class _ImageStats {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_ImageStats.prototype);
      obj.__wbg_ptr = ptr;
      ImageStatsFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      ImageStatsFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_imagestats_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get total_count() {
      const ret = wasm.imagestats_total_count(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get valid_count() {
      const ret = wasm.decodedarray_non_finite_count(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get non_finite_count() {
      const ret = wasm.decodedarray_valid_count(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get max() {
      const ret = wasm.decodedarray_type_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
      const ret = wasm.decodedarray_type_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get std() {
      const ret = wasm.decodedarray_data_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get mean() {
      const ret = wasm.decodedarray_data_min(this.__wbg_ptr);
      return ret;
    }
  };
  if (Symbol.dispose) ImageStats.prototype[Symbol.dispose] = ImageStats.prototype.free;
  var JpegResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_jpegresult_free(ptr >>> 0, 1));
  var JpegResult = class _JpegResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_JpegResult.prototype);
      obj.__wbg_ptr = ptr;
      JpegResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      JpegResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_jpegresult_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    take_data_as_u8() {
      const ret = wasm.jpegresult_take_data_as_u8(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.demosaicresult_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.demosaicresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
      const ret = wasm.demosaicresult_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
  };
  if (Symbol.dispose) JpegResult.prototype[Symbol.dispose] = JpegResult.prototype.free;
  var LabelResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_labelresult_free(ptr >>> 0, 1));
  var LabelResult = class _LabelResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_LabelResult.prototype);
      obj.__wbg_ptr = ptr;
      LabelResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      LabelResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_labelresult_free(ptr, 0);
    }
    /**
     * Moves the label image out. One-shot; see `DecodedArray::take_data_as_f32`.
     * @returns {Int32Array}
     */
    take_labels_as_i32() {
      const ret = wasm.labelresult_take_labels_as_i32(this.__wbg_ptr);
      if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
      }
      var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {number}
     */
    get count() {
      const ret = wasm.demosaicresult_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.demosaicresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.demosaicresult_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
  };
  if (Symbol.dispose) LabelResult.prototype[Symbol.dispose] = LabelResult.prototype.free;
  var LowBitPngJsFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_lowbitpngjs_free(ptr >>> 0, 1));
  var LowBitPngJs = class _LowBitPngJs {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_LowBitPngJs.prototype);
      obj.__wbg_ptr = ptr;
      LowBitPngJsFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      LowBitPngJsFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_lowbitpngjs_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.__wbg_get_lowbitpngjs_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @param {number} arg0
     */
    set width(arg0) {
      wasm.__wbg_set_lowbitpngjs_width(this.__wbg_ptr, arg0);
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.__wbg_get_lowbitpngjs_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @param {number} arg0
     */
    set height(arg0) {
      wasm.__wbg_set_lowbitpngjs_height(this.__wbg_ptr, arg0);
    }
    /**
     * @returns {number}
     */
    get bit_depth() {
      const ret = wasm.__wbg_get_lowbitpngjs_bit_depth(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @param {number} arg0
     */
    set bit_depth(arg0) {
      wasm.__wbg_set_lowbitpngjs_bit_depth(this.__wbg_ptr, arg0);
    }
    /**
     * @returns {number}
     */
    get color_type() {
      const ret = wasm.__wbg_get_lowbitpngjs_color_type(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @param {number} arg0
     */
    set color_type(arg0) {
      wasm.__wbg_set_lowbitpngjs_color_type(this.__wbg_ptr, arg0);
    }
    /**
     * @returns {Uint8Array}
     */
    take_data() {
      const ret = wasm.lowbitpngjs_take_data(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
  };
  if (Symbol.dispose) LowBitPngJs.prototype[Symbol.dispose] = LowBitPngJs.prototype.free;
  var NiftiDatasetFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_niftidataset_free(ptr >>> 0, 1));
  var NiftiDataset = class {
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      NiftiDatasetFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_niftidataset_free(ptr, 0);
    }
    /**
     * @param {Uint8Array} data
     */
    constructor(data) {
      const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.niftidataset_new(ptr0, len0);
      if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
      }
      this.__wbg_ptr = ret[0] >>> 0;
      NiftiDatasetFinalization.register(this, this.__wbg_ptr, this);
      return this;
    }
    /**
     * @param {string} options_json
     * @returns {DecodedArray}
     */
    decode(options_json) {
      const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.niftidataset_decode(this.__wbg_ptr, ptr0, len0);
      if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
      }
      return DecodedArray.__wrap(ret[0]);
    }
  };
  if (Symbol.dispose) NiftiDataset.prototype[Symbol.dispose] = NiftiDataset.prototype.free;
  var NumpyDatasetFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_numpydataset_free(ptr >>> 0, 1));
  var NumpyDataset = class {
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      NumpyDatasetFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_numpydataset_free(ptr, 0);
    }
    /**
     * @param {Uint8Array} data
     */
    constructor(data) {
      const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.numpydataset_new(ptr0, len0);
      if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
      }
      this.__wbg_ptr = ret[0] >>> 0;
      NumpyDatasetFinalization.register(this, this.__wbg_ptr, this);
      return this;
    }
    /**
     * @param {string} options_json
     * @returns {DecodedArray}
     */
    decode(options_json) {
      const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.numpydataset_decode(this.__wbg_ptr, ptr0, len0);
      if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
      }
      return DecodedArray.__wrap(ret[0]);
    }
  };
  if (Symbol.dispose) NumpyDataset.prototype[Symbol.dispose] = NumpyDataset.prototype.free;
  var PngResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_pngresult_free(ptr >>> 0, 1));
  var PngResult = class _PngResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_PngResult.prototype);
      obj.__wbg_ptr = ptr;
      PngResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      PngResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_pngresult_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get color_type() {
      const ret = wasm.decodedarray_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get timing_total_ms() {
      const ret = wasm.decodedarray_data_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {Uint16Array}
     */
    take_data_as_u16() {
      const ret = wasm.pngresult_take_data_as_u16(this.__wbg_ptr);
      var v1 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
      return v1;
    }
    /**
     * @returns {number}
     */
    get timing_decode_ms() {
      const ret = wasm.decodedarray_type_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get timing_convert_ms() {
      const ret = wasm.decodedarray_data_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get timing_read_info_ms() {
      const ret = wasm.decodedarray_type_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.pngresult_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.pngresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
      const ret = wasm.exrresult_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get bit_depth() {
      const ret = wasm.exrresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
  };
  if (Symbol.dispose) PngResult.prototype[Symbol.dispose] = PngResult.prototype.free;
  var PngRgba8JsFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_pngrgba8js_free(ptr >>> 0, 1));
  var PngRgba8Js = class _PngRgba8Js {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_PngRgba8Js.prototype);
      obj.__wbg_ptr = ptr;
      PngRgba8JsFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      PngRgba8JsFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_pngrgba8js_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.demosaicresult_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.demosaicresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * The RGBA bytes; moved out, so a second call returns an empty array.
     * @returns {Uint8Array}
     */
    take_data() {
      const ret = wasm.pngrgba8js_take_data(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
  };
  if (Symbol.dispose) PngRgba8Js.prototype[Symbol.dispose] = PngRgba8Js.prototype.free;
  var PsdCompositePlanJsFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_psdcompositeplanjs_free(ptr >>> 0, 1));
  var PsdCompositePlanJs = class _PsdCompositePlanJs {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_PsdCompositePlanJs.prototype);
      obj.__wbg_ptr = ptr;
      PsdCompositePlanJsFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      PsdCompositePlanJsFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_psdcompositeplanjs_free(ptr, 0);
    }
    /**
     * @returns {Uint32Array}
     */
    get row_counts() {
      const ret = wasm.psdcompositeplanjs_row_counts(this.__wbg_ptr);
      var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * 0 raw, 1 PackBits.
     * @returns {number}
     */
    get compression() {
      const ret = wasm.psdcompositeplanjs_compression(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * `channels * height` row starts, channel-major.
     * @returns {Float64Array}
     */
    get row_offsets() {
      const ret = wasm.psdcompositeplanjs_row_offsets(this.__wbg_ptr);
      var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
      return v1;
    }
    /**
     * @returns {boolean}
     */
    get global_alpha() {
      const ret = wasm.psdcompositeplanjs_global_alpha(this.__wbg_ptr);
      return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.hdrresult_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.pngresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * The output byte (0-3) each planned channel lands in.
     * @returns {Uint8Array}
     */
    get targets() {
      const ret = wasm.psdcompositeplanjs_targets(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
    /**
     * @returns {boolean}
     */
    get grayscale() {
      const ret = wasm.psdcompositeplanjs_grayscale(this.__wbg_ptr);
      return ret !== 0;
    }
  };
  if (Symbol.dispose) PsdCompositePlanJs.prototype[Symbol.dispose] = PsdCompositePlanJs.prototype.free;
  var RawRangeResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_rawrangeresult_free(ptr >>> 0, 1));
  var RawRangeResult = class _RawRangeResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_RawRangeResult.prototype);
      obj.__wbg_ptr = ptr;
      RawRangeResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      RawRangeResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_rawrangeresult_free(ptr, 0);
    }
    /**
     * One-shot: the channel planes, plane after plane, when they were asked
     * for (`output_channels` > 1); empty otherwise.
     * @returns {Uint8Array}
     */
    take_planes() {
      const ret = wasm.rawrangeresult_take_planes(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
    /**
     * @returns {number}
     */
    get max() {
      const ret = wasm.rawrangeresult_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
      const ret = wasm.rawrangeresult_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * False when the carrier has no Rust-side scan; the caller then scans.
     * @returns {boolean}
     */
    get has_range() {
      const ret = wasm.rawrangeresult_has_range(this.__wbg_ptr);
      return ret !== 0;
    }
    /**
     * One-shot: the bytes are moved out.
     * @returns {Uint8Array}
     */
    take_data() {
      const ret = wasm.rawrangeresult_take_data(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
  };
  if (Symbol.dispose) RawRangeResult.prototype[Symbol.dispose] = RawRangeResult.prototype.free;
  var RgbaLayerCompositorFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_rgbalayercompositor_free(ptr >>> 0, 1));
  var RgbaLayerCompositor = class {
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      RgbaLayerCompositorFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_rgbalayercompositor_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get covered_count() {
      const ret = wasm.rgbalayercompositor_covered_count(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @param {Int8Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_i8(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_channels_i8(this.__wbg_ptr, ptr0, len0, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Uint8Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_u8(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_channels_u8(this.__wbg_ptr, ptr0, len0, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {number} opacity
     * @param {number} blend_mode
     */
    finish_isolated(opacity, blend_mode) {
      const ret = wasm.rgbalayercompositor_finish_isolated(this.__wbg_ptr, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Float32Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_f32(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_channels_f32(this.__wbg_ptr, ptr0, len0, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Float64Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_f64(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArrayF64ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_channels_f64(this.__wbg_ptr, ptr0, len0, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Int16Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_i16(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_channels_i16(this.__wbg_ptr, ptr0, len0, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Int32Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_i32(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArray32ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_channels_i32(this.__wbg_ptr, ptr0, len0, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Uint16Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_u16(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_channels_u16(this.__wbg_ptr, ptr0, len0, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Uint32Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_u32(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArray32ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_channels_u32(this.__wbg_ptr, ptr0, len0, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * Start an isolated clipping surface from one 8-bit RGBA raster. Filters
     * modify this straight-colour surface before its original blend mode and
     * opacity are applied to the main document.
     * @param {Uint8Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     */
    begin_isolated_u8(source, width, height, offset_x, offset_y) {
      const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_begin_isolated_u8(this.__wbg_ptr, ptr0, len0, width, height, offset_x, offset_y);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Float32Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     */
    begin_isolated_f32(source, width, height, source_type_max, offset_x, offset_y) {
      const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_begin_isolated_f32(this.__wbg_ptr, ptr0, len0, width, height, source_type_max, offset_x, offset_y);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Uint16Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     */
    begin_isolated_u16(source, width, height, source_type_max, offset_x, offset_y) {
      const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_begin_isolated_u16(this.__wbg_ptr, ptr0, len0, width, height, source_type_max, offset_x, offset_y);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {number} hue_degrees
     * @param {number} saturation_delta
     * @param {number} lightness_delta
     * @param {boolean} colorize
     * @param {number} amount
     */
    isolated_apply_hue(hue_degrees, saturation_delta, lightness_delta, colorize, amount) {
      const ret = wasm.rgbalayercompositor_isolated_apply_hue(this.__wbg_ptr, hue_degrees, saturation_delta, lightness_delta, colorize, amount);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * Apply three 256-entry channel LUTs to the active isolated surface.
     * Values in the LUT use the compositor's native value range.
     * @param {Float32Array} tables
     * @param {number} amount
     */
    isolated_apply_lut(tables, amount) {
      const ptr0 = passArrayF32ToWasm0(tables, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_apply_lut(this.__wbg_ptr, ptr0, len0, amount);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * Apply the remaining pixel-local document adjustments. The operation
     * codes and compact parameter layouts are defined by the layer worker:
     * 2 brightness/contrast, 3 exposure, 4 invert, 5 channel mixer,
     * 6 color balance, 7 black & white, 8 threshold, 9 posterize,
     * 10 gradient-map LUT.
     * @param {number} operation
     * @param {Float32Array} parameters
     * @param {number} amount
     */
    isolated_apply_direct(operation, parameters, amount) {
      const ptr0 = passArrayF32ToWasm0(parameters, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_apply_direct(this.__wbg_ptr, operation, ptr0, len0, amount);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {number} channels
     * @returns {Float32Array}
     */
    take_data_as_channels(channels) {
      const ret = wasm.rgbalayercompositor_take_data_as_channels(this.__wbg_ptr, channels);
      if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
      }
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {Float32Array}
     */
    take_isolated_surface() {
      const ret = wasm.rgbalayercompositor_take_isolated_surface(this.__wbg_ptr);
      if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
      }
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @param {Float32Array} source
     * @param {number} source_type_max
     * @param {number} opacity
     * @param {number} blend_mode
     */
    isolated_add_f32_surface(source, source_type_max, opacity, blend_mode) {
      const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_add_f32_surface(this.__wbg_ptr, ptr0, len0, source_type_max, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Float32Array} source
     * @param {number} source_type_max
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_arithmetic_f32_surface(source, source_type_max, opacity, blend_mode) {
      const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_arithmetic_f32_surface(this.__wbg_ptr, ptr0, len0, source_type_max, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Uint8Array} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_apply_alpha_mask_u8(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
      const ptr0 = passArray8ToWasm0(mask, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_apply_alpha_mask_u8(this.__wbg_ptr, ptr0, len0, width, height, channels, type_max, offset_x, offset_y, invert);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * Apply master plus six selective hue/saturation ranges. `parameters`
     * contains master H/S/L followed by six records of
     * a/b/c/d/H/S/L for red, yellow, green, cyan, blue, and magenta.
     * @param {Float32Array} parameters
     * @param {number} amount
     */
    isolated_apply_selective_hue(parameters, amount) {
      const ptr0 = passArrayF32ToWasm0(parameters, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_apply_selective_hue(this.__wbg_ptr, ptr0, len0, amount);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Float32Array} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_apply_alpha_mask_f32(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
      const ptr0 = passArrayF32ToWasm0(mask, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_apply_alpha_mask_f32(this.__wbg_ptr, ptr0, len0, width, height, channels, type_max, offset_x, offset_y, invert);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Uint16Array} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_apply_alpha_mask_u16(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
      const ptr0 = passArray16ToWasm0(mask, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_apply_alpha_mask_u16(this.__wbg_ptr, ptr0, len0, width, height, channels, type_max, offset_x, offset_y, invert);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    isolated_begin_masked_adjustment() {
      const ret = wasm.rgbalayercompositor_isolated_begin_masked_adjustment(this.__wbg_ptr);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Float32Array} source
     * @param {number} source_type_max
     * @param {number} condition
     * @param {number} threshold
     */
    apply_brightness_mask_f32_surface(source, source_type_max, condition, threshold) {
      const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_apply_brightness_mask_f32_surface(this.__wbg_ptr, ptr0, len0, source_type_max, condition, threshold);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Float32Array} source
     * @param {number} source_type_max
     * @param {number} opacity
     * @param {number} blend_mode
     */
    isolated_add_arithmetic_f32_surface(source, source_type_max, opacity, blend_mode) {
      const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_add_arithmetic_f32_surface(this.__wbg_ptr, ptr0, len0, source_type_max, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Uint8Array} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_finish_masked_adjustment_u8(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
      const ptr0 = passArray8ToWasm0(mask, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_finish_masked_adjustment_u8(this.__wbg_ptr, ptr0, len0, width, height, channels, type_max, offset_x, offset_y, invert);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Float32Array} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_finish_masked_adjustment_f32(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
      const ptr0 = passArrayF32ToWasm0(mask, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_finish_masked_adjustment_f32(this.__wbg_ptr, ptr0, len0, width, height, channels, type_max, offset_x, offset_y, invert);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Uint16Array} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_finish_masked_adjustment_u16(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
      const ptr0 = passArray16ToWasm0(mask, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_isolated_finish_masked_adjustment_u16(this.__wbg_ptr, ptr0, len0, width, height, channels, type_max, offset_x, offset_y, invert);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {number} width
     * @param {number} height
     * @param {number} type_max
     */
    constructor(width, height, type_max) {
      const ret = wasm.rgbalayercompositor_new(width, height, type_max);
      if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
      }
      this.__wbg_ptr = ret[0] >>> 0;
      RgbaLayerCompositorFinalization.register(this, this.__wbg_ptr, this);
      return this;
    }
    /**
     * @param {Uint8Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_u8(source, width, height, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_u8(this.__wbg_ptr, ptr0, len0, width, height, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Float32Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_f32(source, width, height, source_type_max, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_f32(this.__wbg_ptr, ptr0, len0, width, height, source_type_max, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @param {Uint16Array} source
     * @param {number} width
     * @param {number} height
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_u16(source, width, height, source_type_max, offset_x, offset_y, opacity, blend_mode) {
      const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.rgbalayercompositor_add_u16(this.__wbg_ptr, ptr0, len0, width, height, source_type_max, offset_x, offset_y, opacity, blend_mode);
      if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
      }
    }
    /**
     * @returns {number}
     */
    get max_value() {
      const ret = wasm.rgbalayercompositor_max_value(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get min_value() {
      const ret = wasm.rgbalayercompositor_min_value(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {Float32Array}
     */
    take_data() {
      const ret = wasm.rgbalayercompositor_take_data(this.__wbg_ptr);
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
  };
  if (Symbol.dispose) RgbaLayerCompositor.prototype[Symbol.dispose] = RgbaLayerCompositor.prototype.free;
  var StabilityCurveResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_stabilitycurveresult_free(ptr >>> 0, 1));
  var StabilityCurveResult = class _StabilityCurveResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_StabilityCurveResult.prototype);
      obj.__wbg_ptr = ptr;
      StabilityCurveResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      StabilityCurveResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_stabilitycurveresult_free(ptr, 0);
    }
    /**
     * @returns {Uint32Array}
     */
    get object_counts() {
      const ret = wasm.stabilitycurveresult_object_counts(this.__wbg_ptr);
      var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {number}
     */
    get plateau_width() {
      const ret = wasm.stabilitycurveresult_plateau_width(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get suggested_bin() {
      const ret = wasm.exrresult_height(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {Float64Array}
     */
    get area_fractions() {
      const ret = wasm.stabilitycurveresult_area_fractions(this.__wbg_ptr);
      var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
      return v1;
    }
    /**
     * @returns {Int32Array}
     */
    get bins() {
      const ret = wasm.stabilitycurveresult_bins(this.__wbg_ptr);
      var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get values() {
      const ret = wasm.stabilitycurveresult_values(this.__wbg_ptr);
      var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
      return v1;
    }
  };
  if (Symbol.dispose) StabilityCurveResult.prototype[Symbol.dispose] = StabilityCurveResult.prototype.free;
  var TiffFloatStripPlanJsFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_tifffloatstripplanjs_free(ptr >>> 0, 1));
  var TiffFloatStripPlanJs = class _TiffFloatStripPlanJs {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_TiffFloatStripPlanJs.prototype);
      obj.__wbg_ptr = ptr;
      TiffFloatStripPlanJsFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      TiffFloatStripPlanJsFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_tifffloatstripplanjs_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get tile_width() {
      const ret = wasm.tifffloatstripplanjs_tile_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * Blocks in the file, which is what `offsets`/`counts` list.
     * @returns {number}
     */
    get block_count() {
      const ret = wasm.tifffloatstripplanjs_block_count(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get compression() {
      const ret = wasm.stabilitycurveresult_plateau_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * `JPEGTables` to complete each JPEG block with before decoding it; empty
     * when there are none or the file is not JPEG-compressed.
     * @returns {Uint8Array}
     */
    get jpeg_tables() {
      const ret = wasm.tifffloatstripplanjs_jpeg_tables(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
    /**
     * @returns {number}
     */
    get orientation() {
      const ret = wasm.tifffloatstripplanjs_orientation(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * Units of work, NOT blocks: tile rows for a tiled file.
     * @returns {number}
     */
    get strip_count() {
      const ret = wasm.tifffloatstripplanjs_strip_count(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get tile_length() {
      const ret = wasm.tifffloatstripplanjs_tile_length(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get blocks_across() {
      const ret = wasm.tifffloatstripplanjs_blocks_across(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {boolean}
     */
    get little_endian() {
      const ret = wasm.tifffloatstripplanjs_little_endian(this.__wbg_ptr);
      return ret !== 0;
    }
    /**
     * @returns {TiffPreviewInput}
     */
    preview_input() {
      const ret = wasm.tifffloatstripplanjs_preview_input(this.__wbg_ptr);
      return TiffPreviewInput.__wrap(ret);
    }
    /**
     * @returns {number}
     */
    get sample_format() {
      const ret = wasm.rgbalayercompositor_covered_count(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get rows_per_strip() {
      const ret = wasm.tifffloatstripplanjs_rows_per_strip(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get bits_per_sample() {
      const ret = wasm.exrresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * All plane blocks across one full-width band.
     * @returns {number}
     */
    get blocks_per_unit() {
      const ret = wasm.tifffloatstripplanjs_blocks_per_unit(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get planar_configuration() {
      const ret = wasm.decodedarray_bits_per_sample(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get photometric_interpretation() {
      const ret = wasm.decodedarray_sample_kind(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get lerc_additional_compression() {
      const ret = wasm.tifffloatstripplanjs_lerc_additional_compression(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.hdrresult_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get counts() {
      const ret = wasm.tifffloatstripplanjs_counts(this.__wbg_ptr);
      var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
      return v1;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.pngresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * Strip byte offsets as f64 (exact for any offset below 2^53, which covers
     * BigTIFF in practice and avoids BigInt64Array plumbing on the JS side).
     * @returns {Float64Array}
     */
    get offsets() {
      const ret = wasm.tifffloatstripplanjs_offsets(this.__wbg_ptr);
      var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
      return v1;
    }
    /**
     * @returns {number}
     */
    get channels() {
      const ret = wasm.psdcompositeplanjs_compression(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get predictor() {
      const ret = wasm.decodedarray_height(this.__wbg_ptr);
      return ret >>> 0;
    }
  };
  if (Symbol.dispose) TiffFloatStripPlanJs.prototype[Symbol.dispose] = TiffFloatStripPlanJs.prototype.free;
  var TiffPreviewInputFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_tiffpreviewinput_free(ptr >>> 0, 1));
  var TiffPreviewInput = class _TiffPreviewInput {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_TiffPreviewInput.prototype);
      obj.__wbg_ptr = ptr;
      TiffPreviewInputFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      TiffPreviewInputFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_tiffpreviewinput_free(ptr, 0);
    }
    /**
     * @returns {any}
     */
    get memory() {
      const ret = wasm.tiffpreviewinput_memory(this.__wbg_ptr);
      return ret;
    }
    /**
     * @param {Uint32Array} counts
     * @param {number} first
     * @param {number} rows
     * @param {number} step
     * @returns {TiffPreviewRangeResult}
     */
    sample(counts, first, rows, step) {
      const ptr0 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.tiffpreviewinput_sample(this.__wbg_ptr, ptr0, len0, first, rows, step);
      if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
      }
      return TiffPreviewRangeResult.__wrap(ret[0]);
    }
    /**
     * The caller must discard its view before any other WASM call.
     * @param {number} length
     * @returns {number}
     */
    input_ptr(length) {
      const ret = wasm.tiffpreviewinput_input_ptr(this.__wbg_ptr, length);
      if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
      }
      return ret[0] >>> 0;
    }
  };
  if (Symbol.dispose) TiffPreviewInput.prototype[Symbol.dispose] = TiffPreviewInput.prototype.free;
  var TiffPreviewRangeResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_tiffpreviewrangeresult_free(ptr >>> 0, 1));
  var TiffPreviewRangeResult = class _TiffPreviewRangeResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_TiffPreviewRangeResult.prototype);
      obj.__wbg_ptr = ptr;
      TiffPreviewRangeResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      TiffPreviewRangeResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_tiffpreviewrangeresult_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get max() {
      const ret = wasm.tiffpreviewrangeresult_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
      const ret = wasm.tiffpreviewrangeresult_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * One-shot: the preview samples are moved out.
     * @returns {Float32Array}
     */
    take_data() {
      const ret = wasm.tiffpreviewrangeresult_take_data(this.__wbg_ptr);
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
  };
  if (Symbol.dispose) TiffPreviewRangeResult.prototype[Symbol.dispose] = TiffPreviewRangeResult.prototype.free;
  var TiffRegionDecoderFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_tiffregiondecoder_free(ptr >>> 0, 1));
  var TiffRegionDecoder = class {
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      TiffRegionDecoderFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_tiffregiondecoder_free(ptr, 0);
    }
    /**
     * @param {Uint8Array} data
     */
    constructor(data) {
      const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
      const len0 = WASM_VECTOR_LEN;
      const ret = wasm.tiffregiondecoder_new(ptr0, len0);
      this.__wbg_ptr = ret >>> 0;
      TiffRegionDecoderFinalization.register(this, this.__wbg_ptr, this);
      return this;
    }
    /**
     * @param {number} page_index
     * @param {number} x
     * @param {number} y
     * @param {number} width
     * @param {number} height
     * @returns {TiffRegionJs}
     */
    decode(page_index, x, y, width, height) {
      const ret = wasm.tiffregiondecoder_decode(this.__wbg_ptr, page_index, x, y, width, height);
      if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
      }
      return TiffRegionJs.__wrap(ret[0]);
    }
  };
  if (Symbol.dispose) TiffRegionDecoder.prototype[Symbol.dispose] = TiffRegionDecoder.prototype.free;
  var TiffRegionJsFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_tiffregionjs_free(ptr >>> 0, 1));
  var TiffRegionJs = class _TiffRegionJs {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_TiffRegionJs.prototype);
      obj.__wbg_ptr = ptr;
      TiffRegionJsFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      TiffRegionJsFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_tiffregionjs_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get sample_format() {
      const ret = wasm.hdrresult_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * Strips or tiles actually read. The number a caller watches to confirm
     * the cost is following the window and not the file.
     * @returns {number}
     */
    get blocks_decoded() {
      const ret = wasm.pngresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get bits_per_sample() {
      const ret = wasm.tiffregionjs_bits_per_sample(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * Moves the samples out; a second call returns an empty array, as with the
     * other decode results.
     * @returns {Float32Array}
     */
    take_data_as_f32() {
      const ret = wasm.tiffregionjs_take_data_as_f32(this.__wbg_ptr);
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {number}
     */
    get x() {
      const ret = wasm.demosaicresult_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get y() {
      const ret = wasm.demosaicresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.demosaicresult_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.hdrscanlineplanjs_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
      const ret = wasm.hdrscanlineplanjs_height(this.__wbg_ptr);
      return ret >>> 0;
    }
  };
  if (Symbol.dispose) TiffRegionJs.prototype[Symbol.dispose] = TiffRegionJs.prototype.free;
  var TiffResultFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_tiffresult_free(ptr >>> 0, 1));
  var TiffResult = class _TiffResult {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_TiffResult.prototype);
      obj.__wbg_ptr = ptr;
      TiffResultFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      TiffResultFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_tiffresult_free(ptr, 0);
    }
    /**
     * Channel planes of an f32 result (empty when not applicable). Read
     * before taking the data.
     * @returns {Float32Array}
     */
    planes_f32() {
      const ret = wasm.tiffresult_planes_f32(this.__wbg_ptr);
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {number}
     */
    get tile_count() {
      const ret = wasm.exrzipplanjs_data_y(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get tile_width() {
      const ret = wasm.exrzipplanjs_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get compression() {
      const ret = wasm.tiffresult_compression(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get sample_kind() {
      const ret = wasm.tiffresult_sample_kind(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get strip_count() {
      const ret = wasm.tiffresult_strip_count(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get tile_length() {
      const ret = wasm.tiffresult_tile_length(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.tiffresult_all_tags_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {boolean}
     */
    get direct_decode() {
      const ret = wasm.tiffresult_direct_decode(this.__wbg_ptr);
      return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get sample_format() {
      const ret = wasm.tiffresult_sample_format(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {Uint8Array}
     */
    get_data_bytes() {
      const ret = wasm.tiffresult_get_data_bytes(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
    /**
     * @returns {number}
     */
    get rows_per_strip() {
      const ret = wasm.tiffresult_rows_per_strip(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get timing_pack_ms() {
      const ret = wasm.tiffresult_timing_pack_ms(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get bits_per_sample() {
      const ret = wasm.tifffloatstripplanjs_blocks_across(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {Float32Array}
     */
    get_data_as_f32() {
      const ret = wasm.tiffresult_get_data_as_f32(this.__wbg_ptr);
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    take_data_as_u8() {
      const ret = wasm.tiffresult_take_data_as_u8(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
    /**
     * @returns {number}
     */
    get timing_stats_ms() {
      const ret = wasm.tiffresult_timing_stats_ms(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {Float32Array}
     */
    take_data_as_f32() {
      const ret = wasm.tiffresult_take_data_as_f32(this.__wbg_ptr);
      var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
      return v1;
    }
    /**
     * @returns {number}
     */
    get timing_decode_ms() {
      const ret = wasm.decodedarray_valid_count(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get timing_convert_ms() {
      const ret = wasm.imagestats_total_count(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get timing_metadata_ms() {
      const ret = wasm.decodedarray_non_finite_count(this.__wbg_ptr);
      return ret;
    }
    /**
     * What the file's other images are — pages, pyramid overviews, or masks —
     * as JSON. Empty for a file with no readable directory. See
     * `formats::tiff::pages`.
     * @returns {string}
     */
    get page_directory_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.tiffresult_page_directory_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {number}
     */
    get planar_configuration() {
      const ret = wasm.tiffresult_planar_configuration(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get strip_byte_count_max() {
      const ret = wasm.tiffresult_strip_byte_count_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get strip_byte_count_total() {
      const ret = wasm.tiffresult_strip_byte_count_total(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get photometric_interpretation() {
      const ret = wasm.tiffresult_photometric_interpretation(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get width() {
      const ret = wasm.decodedarray_source_data_offset(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
      const ret = wasm.tifffloatstripplanjs_tile_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {string}
     */
    get ome_xml() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.tiffresult_ome_xml(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {number}
     */
    get channels() {
      const ret = wasm.tiffresult_channels(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get data_len() {
      const ret = wasm.tiffresult_data_len(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * GeoTIFF georeferencing as JSON — the unpacked key directory's CRS plus
     * the raster-to-model transform. Empty for a TIFF that carries none.
     * @returns {string}
     */
    get geo_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.tiffresult_geo_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {number}
     */
    get max_value() {
      const ret = wasm.decodedarray_data_max(this.__wbg_ptr);
      return ret;
    }
    /**
     * @returns {number}
     */
    get min_value() {
      const ret = wasm.decodedarray_data_min(this.__wbg_ptr);
      return ret;
    }
    /**
     * Channel planes of a u8/u16 result as bytes (empty when not applicable).
     * Read before taking the data.
     * @returns {Uint8Array}
     */
    planes_u8() {
      const ret = wasm.tiffresult_planes_u8(this.__wbg_ptr);
      var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
      wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
      return v1;
    }
    /**
     * @returns {number}
     */
    get predictor() {
      const ret = wasm.tiffresult_predictor(this.__wbg_ptr);
      return ret >>> 0;
    }
  };
  if (Symbol.dispose) TiffResult.prototype[Symbol.dispose] = TiffResult.prototype.free;
  var TiffStripMetadataJsFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_tiffstripmetadatajs_free(ptr >>> 0, 1));
  var TiffStripMetadataJs = class _TiffStripMetadataJs {
    static __wrap(ptr) {
      ptr = ptr >>> 0;
      const obj = Object.create(_TiffStripMetadataJs.prototype);
      obj.__wbg_ptr = ptr;
      TiffStripMetadataJsFinalization.register(obj, obj.__wbg_ptr, obj);
      return obj;
    }
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      TiffStripMetadataJsFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_tiffstripmetadatajs_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get page_count() {
      const ret = wasm.stabilitycurveresult_plateau_width(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.tiffstripmetadatajs_all_tags_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {number}
     */
    get rows_per_strip() {
      const ret = wasm.exrresult_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {string}
     */
    get page_directory_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.tiffstripmetadatajs_page_directory_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {number}
     */
    get photometric_interpretation() {
      const ret = wasm.decodedarray_height(this.__wbg_ptr);
      return ret >>> 0;
    }
    /**
     * @returns {string}
     */
    get ome_xml() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.tiffstripmetadatajs_ome_xml(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
    /**
     * @returns {string}
     */
    get geo_json() {
      let deferred1_0;
      let deferred1_1;
      try {
        const ret = wasm.tiffstripmetadatajs_geo_json(this.__wbg_ptr);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
      } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
      }
    }
  };
  if (Symbol.dispose) TiffStripMetadataJs.prototype[Symbol.dispose] = TiffStripMetadataJs.prototype.free;
  var EXPECTED_RESPONSE_TYPES = /* @__PURE__ */ new Set(["basic", "cors", "default"]);
  async function __wbg_load(module, imports) {
    if (typeof Response === "function" && module instanceof Response) {
      if (typeof WebAssembly.instantiateStreaming === "function") {
        try {
          return await WebAssembly.instantiateStreaming(module, imports);
        } catch (e2) {
          const validResponse = module.ok && EXPECTED_RESPONSE_TYPES.has(module.type);
          if (validResponse && module.headers.get("Content-Type") !== "application/wasm") {
            console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e2);
          } else {
            throw e2;
          }
        }
      }
      const bytes = await module.arrayBuffer();
      return await WebAssembly.instantiate(bytes, imports);
    } else {
      const instance = await WebAssembly.instantiate(module, imports);
      if (instance instanceof WebAssembly.Instance) {
        return { instance, module };
      } else {
        return instance;
      }
    }
  }
  function __wbg_get_imports() {
    const imports = {};
    imports.wbg = {};
    imports.wbg.__wbg___wbindgen_copy_to_typed_array_33fbd71146904370 = function(arg0, arg1, arg2) {
      new Uint8Array(arg2.buffer, arg2.byteOffset, arg2.byteLength).set(getArrayU8FromWasm0(arg0, arg1));
    };
    imports.wbg.__wbg___wbindgen_memory_27faa6e0e73716bd = function() {
      const ret = wasm.memory;
      return ret;
    };
    imports.wbg.__wbg___wbindgen_throw_b855445ff6a94295 = function(arg0, arg1) {
      throw new Error(getStringFromWasm0(arg0, arg1));
    };
    imports.wbg.__wbg_error_7534b8e9a36f1ab4 = function(arg0, arg1) {
      let deferred0_0;
      let deferred0_1;
      try {
        deferred0_0 = arg0;
        deferred0_1 = arg1;
        console.error(getStringFromWasm0(arg0, arg1));
      } finally {
        wasm.__wbindgen_free(deferred0_0, deferred0_1, 1);
      }
    };
    imports.wbg.__wbg_length_4126f257d88ef51e = function(arg0) {
      const ret = arg0.length;
      return ret;
    };
    imports.wbg.__wbg_length_58bec3c3f0487eb5 = function(arg0) {
      const ret = arg0.length;
      return ret;
    };
    imports.wbg.__wbg_length_69bca3cb64fc8748 = function(arg0) {
      const ret = arg0.length;
      return ret;
    };
    imports.wbg.__wbg_new_8a6f238a6ece86ea = function() {
      const ret = new Error();
      return ret;
    };
    imports.wbg.__wbg_now_793306c526e2e3b6 = function() {
      const ret = Date.now();
      return ret;
    };
    imports.wbg.__wbg_set_7a75d83ea249c6e0 = function(arg0, arg1, arg2) {
      arg0.set(getArrayU16FromWasm0(arg1, arg2));
    };
    imports.wbg.__wbg_set_9e6516df7b7d0f19 = function(arg0, arg1, arg2) {
      arg0.set(getArrayU8FromWasm0(arg1, arg2));
    };
    imports.wbg.__wbg_set_eaa55bcb7597ecca = function(arg0, arg1, arg2) {
      arg0.set(getArrayF32FromWasm0(arg1, arg2));
    };
    imports.wbg.__wbg_stack_0ed75d68575b0f3c = function(arg0, arg1) {
      const ret = arg1.stack;
      const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
      const len1 = WASM_VECTOR_LEN;
      getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
      getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    };
    imports.wbg.__wbg_subarray_480600f3d6a9f26c = function(arg0, arg1, arg2) {
      const ret = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
      return ret;
    };
    imports.wbg.__wbg_subarray_b24c6237257bcd4d = function(arg0, arg1, arg2) {
      const ret = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
      return ret;
    };
    imports.wbg.__wbg_subarray_e9ae4d887d066081 = function(arg0, arg1, arg2) {
      const ret = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
      return ret;
    };
    imports.wbg.__wbindgen_cast_2241b6af4c4b2941 = function(arg0, arg1) {
      const ret = getStringFromWasm0(arg0, arg1);
      return ret;
    };
    imports.wbg.__wbindgen_init_externref_table = function() {
      const table = wasm.__wbindgen_externrefs;
      const offset = table.grow(4);
      table.set(0, void 0);
      table.set(offset + 0, void 0);
      table.set(offset + 1, null);
      table.set(offset + 2, true);
      table.set(offset + 3, false);
      ;
    };
    return imports;
  }
  function __wbg_finalize_init(instance, module) {
    wasm = instance.exports;
    __wbg_init.__wbindgen_wasm_module = module;
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedInt32ArrayMemory0 = null;
    cachedUint16ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
  }
  function initSync(module) {
    if (wasm !== void 0) return wasm;
    if (typeof module !== "undefined") {
      if (Object.getPrototypeOf(module) === Object.prototype) {
        ({ module } = module);
      } else {
        console.warn("using deprecated parameters for `initSync()`; pass a single object instead");
      }
    }
    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
      module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
  }
  async function __wbg_init(module_or_path) {
    if (wasm !== void 0) return wasm;
    if (typeof module_or_path !== "undefined") {
      if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
        ({ module_or_path } = module_or_path);
      } else {
        console.warn("using deprecated parameters for the initialization function; pass a single object instead");
      }
    }
    if (typeof module_or_path === "undefined") {
      module_or_path = new URL("wasm/tiff-wasm.wasm", self.location.href);
    }
    const imports = __wbg_get_imports();
    if (typeof module_or_path === "string" || typeof Request === "function" && module_or_path instanceof Request || typeof URL === "function" && module_or_path instanceof URL) {
      module_or_path = fetch(module_or_path);
    }
    const { instance, module } = await __wbg_load(await module_or_path, imports);
    return __wbg_finalize_init(instance, module);
  }

  // media/modules/scalar-range.ts
  function scalarRange(data) {
    const chunk = 512 * 1024 / data.BYTES_PER_ELEMENT;
    const ceiling = data instanceof Float32Array ? Infinity : data instanceof Uint16Array ? 65535 : 255;
    let min = Infinity, max = -Infinity, nonFiniteCount = 0;
    for (let i2 = 0; i2 < data.length; i2 += chunk) {
      const part = data.subarray(i2, i2 + chunk);
      const [lo, hi, bad] = part instanceof Float32Array ? scalar_range_f32(part) : part instanceof Uint16Array ? scalar_range_u16(part) : scalar_range_u8(part);
      if (lo < min) min = lo;
      if (hi > max) max = hi;
      nonFiniteCount += bad;
      if (min === 0 && max === ceiling) break;
    }
    return { min, max, validCount: data.length - nonFiniteCount, nonFiniteCount };
  }

  // media/fast-raw-worker.ts
  var wasmReady = false;
  self.onmessage = (event) => {
    const message = event.data;
    if (message.type === "init") {
      if (message.tiffWasmModule || message.tiffWasmBuffer) {
        try {
          initSync({ module: message.tiffWasmModule || message.tiffWasmBuffer });
          wasmReady = true;
        } catch {
        }
      }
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
      const result = format === "ppm" ? decodeBinaryNetpbmFast(buffer, wasmReady ? swap_sample_bytes : void 0) : format === "npy" ? decodeNativeNpyFast(buffer, options?.computeStats ?? true, options?.numpyDataset === true, wasmReady ? scalarRange : void 0) : format === "pfm" ? decodeNativePfmFast(buffer) : null;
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
