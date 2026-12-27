/**
 * Measurement subsystem tests.
 *
 * These run against the unbundled ESM output in out/media/modules/measure, so
 * they exercise exactly the code the webview loads. Every assertion checks a
 * number against an independently known answer (an analytic area, a synthetic
 * image with a planted object, a round trip through a file format) rather than
 * against a previously recorded output, because the whole point of this
 * subsystem is that the numbers are right.
 *
 * Run with: node test/measurement-test.js  (after npm run compile)
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const OUT = path.join(__dirname, '..', 'out', 'media', 'modules', 'measure');
const moduleUrl = name => require('url').pathToFileURL(path.join(OUT, name)).href;

let passed = 0;
let failed = 0;

async function test(name, fn) {
	try {
		// Awaited so a case may be async: measurement calls that reach
		// WebAssembly (particle labelling) return promises. `await` on a
		// non-promise is a no-op, so synchronous cases are unaffected.
		await fn();
		passed++;
		console.log(`  ✅ ${name}`);
	} catch (error) {
		failed++;
		console.log(`  ❌ ${name}`);
		console.log(`     ${error.message}`);
	}
}

/** Assert two numbers agree to a relative tolerance. */
function close(actual, expected, tolerance, label) {
	const scale = Math.max(1e-12, Math.abs(expected));
	const relative = Math.abs(actual - expected) / scale;
	assert.ok(
		relative <= tolerance,
		`${label}: expected ~${expected}, got ${actual} (relative error ${relative.toFixed(4)} > ${tolerance})`,
	);
}

/** A single-channel float image with a filled disc of the given radius. */
function discImage(width, height, cx, cy, radius, inside = 200, outside = 20) {
	const data = new Float32Array(width * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const dx = x - cx;
			const dy = y - cy;
			data[y * width + x] = (dx * dx + dy * dy <= radius * radius) ? inside : outside;
		}
	}
	return { width, height, channels: 1, data, isFloat: true, typeMax: 255 };
}

async function main() {
	// The measurement modules reach WebAssembly through
	// media/modules/tiff-wasm-wrapper.ts, which cannot self-initialize under
	// Node: the wasm-pack "web" glue fetches its payload from a URL. Initialize
	// the SAME module instance here with explicit bytes first — wasm-bindgen's
	// init short-circuits when it is already initialized, so the wrapper then
	// picks up this instance instead of trying to fetch.
	const wasmJs = path.join(__dirname, '..', 'out', 'media', 'wasm', 'tiff-wasm.js');
	const wasmBin = path.join(__dirname, '..', 'out', 'media', 'wasm', 'tiff-wasm.wasm');
	if (!fs.existsSync(wasmBin)) {
		// A missing build artifact must fail the run, not pass it unexercised.
		console.log('❌ out/media/wasm/tiff-wasm.wasm not found — run `npm run compile` first.');
		process.exitCode = 1;
		return;
	}
	const wasmModule = await import(wasmJs.replace(/\\/g, '/'));
	await wasmModule.default({ module_or_path: fs.readFileSync(wasmBin) });

	const geometry = await import(moduleUrl('geometry.js'));
	const statistics = await import(moduleUrl('statistics.js'));
	const threshold = await import(moduleUrl('threshold.js'));
	const particles = await import(moduleUrl('particles.js'));
	const segmentation = await import(moduleUrl('segmentation.js'));
	const imagej = await import(moduleUrl('imagej-roi.js'));
	const expression = await import(moduleUrl('expression.js'));
	const roiIo = await import(moduleUrl('roi-io.js'));
	const calibration = await import(moduleUrl('calibration.js'));
	const types = await import(moduleUrl('types.js'));

	const PIXELS = { pixelWidth: 1, pixelHeight: 1, unit: 'px', origin: 'none' };

	console.log('\n📐 Geometry');

	await test('rectangle rasterises to exactly its pixel count', () => {
		const roi = { id: 'a', name: 'a', kind: 'rect', x: 10, y: 20, width: 30, height: 40 };
		const mask = geometry.rasterizeRoi(roi, 200, 200);
		assert.strictEqual(mask.count, 30 * 40);
		assert.strictEqual(mask.x, 10);
		assert.strictEqual(mask.y, 20);
	});

	await test('rectangle clips to the image instead of overflowing', () => {
		const roi = { id: 'a', name: 'a', kind: 'rect', x: 90, y: 90, width: 50, height: 50 };
		const mask = geometry.rasterizeRoi(roi, 100, 100);
		assert.strictEqual(mask.count, 10 * 10);
	});

	await test('ellipse area approaches pi*a*b', () => {
		const roi = { id: 'a', name: 'a', kind: 'ellipse', x: 0, y: 0, width: 100, height: 60 };
		const mask = geometry.rasterizeRoi(roi, 200, 200);
		close(mask.count, Math.PI * 50 * 30, 0.01, 'ellipse area');
	});

	await test('polygon area matches the shoelace formula', () => {
		// A 40x40 square expressed as a polygon.
		const points = [10, 10, 50, 10, 50, 50, 10, 50];
		const mask = geometry.rasterizePolygon(points, 100, 100);
		close(mask.count, geometry.polygonArea(points), 0.05, 'polygon area');
	});

	await test('adjacent polygons do not double-count their shared edge', () => {
		// The half-open scanline rule is what guarantees this; without it a
		// shared boundary lands in both regions and every area is inflated.
		const left = geometry.rasterizePolygon([0, 0, 20, 0, 20, 20, 0, 20], 100, 100);
		const right = geometry.rasterizePolygon([20, 0, 40, 0, 40, 20, 20, 20], 100, 100);
		let overlap = 0;
		for (let y = 0; y < 20; y++) {
			for (let x = 0; x < 40; x++) {
				const inLeft = x >= left.x && x < left.x + left.width && y >= left.y && y < left.y + left.height
					&& left.mask[(y - left.y) * left.width + (x - left.x)];
				const inRight = x >= right.x && x < right.x + right.width && y >= right.y && y < right.y + right.height
					&& right.mask[(y - right.y) * right.width + (x - right.x)];
				if (inLeft && inRight) { overlap++; }
			}
		}
		assert.strictEqual(overlap, 0, 'shared edge was counted twice');
	});

	await test('convex hull of a square keeps four corners', () => {
		const points = [0, 0, 5, 0, 10, 0, 10, 10, 5, 5, 0, 10, 3, 1];
		const hull = geometry.convexHull(points);
		assert.strictEqual(hull.length / 2, 4);
	});

	await test('Feret diameter of a square is its diagonal', () => {
		const points = [0, 0, 10, 0, 10, 10, 0, 10];
		const feret = geometry.feretDiameters(points);
		close(feret.feret, Math.hypot(10, 10), 0.001, 'max Feret');
		close(feret.minFeret, 10, 0.001, 'min Feret');
	});

	await test('Feret honours anisotropic calibration', () => {
		const points = [0, 0, 10, 0, 10, 10, 0, 10];
		// 2 units per pixel in x makes the square a 20x10 rectangle.
		const feret = geometry.feretDiameters(points, 2, 1);
		close(feret.feret, Math.hypot(20, 10), 0.001, 'calibrated max Feret');
	});

	await test('fitted ellipse recovers the axes of a known ellipse', () => {
		const roi = { id: 'a', name: 'a', kind: 'ellipse', x: 0, y: 0, width: 120, height: 40 };
		const mask = geometry.rasterizeRoi(roi, 200, 200);
		const fit = geometry.fitEllipse(mask);
		close(fit.major, 120, 0.03, 'major axis');
		close(fit.minor, 40, 0.05, 'minor axis');
		close(fit.centroidX, 60, 0.02, 'centroid x');
	});

	await test('traced perimeter of a disc is near 2*pi*r', () => {
		const roi = { id: 'a', name: 'a', kind: 'ellipse', x: 0, y: 0, width: 101, height: 101 };
		const mask = geometry.rasterizeRoi(roi, 200, 200);
		// The corrected chain-code estimator should land within a few percent;
		// an uncorrected staircase count would be ~27% high.
		close(geometry.maskPerimeter(mask), 2 * Math.PI * 50.5, 0.06, 'disc perimeter');
	});

	await test('traced perimeter uses each step\'s own length on non-square pixels', () => {
		// A physical circle of radius 60 µm imaged with 1 x 2 µm pixels is a
		// 120 x 60 pixel ellipse. An averaged 1.5 µm step made it 15% long.
		const roi = { id: 'a', name: 'a', kind: 'ellipse', x: 0, y: 0, width: 120, height: 60 };
		const mask = geometry.rasterizeRoi(roi, 200, 200);
		close(geometry.maskPerimeter(mask, 1, 2), 2 * Math.PI * 60, 0.04, 'circle on 1x2 pixels');
		close(geometry.maskPerimeter(geometry.rasterizeRoi({ ...roi, width: 60, height: 120 }, 200, 200), 2, 1), 2 * Math.PI * 60, 0.04, 'circle on 2x1 pixels');
	});

	await test('a traced mask measures its hull on pixel edges, like the same shape drawn', () => {
		const source = { width: 200, height: 200, channels: 1, data: new Float32Array(200 * 200), isFloat: true, typeMax: 1 };
		const calibration = { pixelWidth: 1, pixelHeight: 1, unit: 'px', origin: 'none' };
		const drawn = { id: 'r', name: 'r', kind: 'rect', x: 10, y: 20, width: 30, height: 40 };
		const region = geometry.rasterizeRoi(drawn, 200, 200);
		const traced = { id: 'm', name: 'm', kind: 'mask', x: region.x, y: region.y, width: region.width, height: region.height, mask: region.mask };
		const a = statistics.measureRoi(drawn, source, calibration, 0);
		const b = statistics.measureRoi(traced, source, calibration, 0);
		close(b.feret, a.feret, 1e-12, 'traced Feret (was one pixel short)');
		close(b.minFeret, 30, 1e-12, 'traced MinFeret');
		close(b.solidity, 1, 1e-12, 'a rectangle is fully convex (solidity was above 1)');
		const ellipse = geometry.rasterizeRoi({ id: 'e', name: 'e', kind: 'ellipse', x: 0, y: 0, width: 120, height: 40 }, 200, 200);
		const rowE = statistics.measureRoi({ id: 'e', name: 'e', kind: 'mask', ...ellipse }, source, calibration, 0);
		assert.ok(rowE.solidity <= 1, `solidity ${rowE.solidity} above 1`);
	});

	await test('freehand simplification keeps the shape but drops redundant points', () => {
		const dense = [];
		for (let i = 0; i <= 100; i++) { dense.push(i, 0); }
		const simplified = geometry.simplifyPolyline(dense, 0.5);
		assert.strictEqual(simplified.length / 2, 2, 'a straight line needs two points');
	});

	console.log('\n📊 Statistics');

	await test('mean and stddev of a uniform region are exact', () => {
		const source = discImage(64, 64, 32, 32, 100, 42, 42);
		const roi = { id: 'a', name: 'a', kind: 'rect', x: 0, y: 0, width: 64, height: 64 };
		const row = statistics.measureRoi(roi, source, PIXELS, 0);
		close(row.mean, 42, 1e-9, 'mean');
		assert.ok(row.stdDev < 1e-6, `stddev should be 0, got ${row.stdDev}`);
		assert.strictEqual(row.min, 42);
		assert.strictEqual(row.max, 42);
	});

	await test('mode of whole-number samples is the most frequent value, not a bin centre', () => {
		const data = new Float32Array([0, 5, 5, 5, 7, 7, 254, 254, 254, 254, 1, 2]);
		const source = { width: 4, height: 3, channels: 1, isFloat: false, typeMax: 255, data };
		const row = statistics.measureRoi({ id: 'a', name: 'a', kind: 'rect', x: 0, y: 0, width: 4, height: 3 }, source, PIXELS, 0);
		assert.strictEqual(row.mode, 254);
		data[9] = 3; // now 5 and 254 tie at three each: the smaller wins, as in ImageJ
		assert.strictEqual(statistics.measureRoi({ id: 'a', name: 'a', kind: 'rect', x: 0, y: 0, width: 4, height: 3 }, source, PIXELS, 0).mode, 5);
		data[9] = 254;
		const fractional = { ...source, isFloat: true, data: data.map((value, i) => value + i * 0.001) };
		const binned = statistics.measureRoi({ id: 'a', name: 'a', kind: 'rect', x: 0, y: 0, width: 4, height: 3 }, fractional, PIXELS, 0).mode;
		assert.ok(binned > 250 && binned < 256, `fractional data keeps the binned mode, got ${binned}`);
	});

	await test('NaN pixels are excluded from statistics, not treated as zero', () => {
		const source = discImage(10, 10, 5, 5, 100, 10, 10);
		source.data[0] = NaN;
		source.data[1] = Infinity;
		const roi = { id: 'a', name: 'a', kind: 'rect', x: 0, y: 0, width: 10, height: 10 };
		const row = statistics.measureRoi(roi, source, PIXELS, 0);
		// Coercing NaN to 0 would drag the mean to 9.8.
		close(row.mean, 10, 1e-9, 'mean with non-finite pixels');
		assert.strictEqual(row.nonFiniteCount, 2);
		assert.strictEqual(row.pixelCount, 100, 'area still counts every pixel in the ROI');
	});

	await test('the no-data value is excluded from statistics like NaN', () => {
		const source = discImage(10, 10, 5, 5, 100, 10, 10);
		source.data[0] = -9999;
		source.data[1] = -9999;
		source.data[2] = NaN;
		source.nodataValue = -9999;
		const rect = { id: 'a', name: 'a', kind: 'rect', x: 0, y: 0, width: 10, height: 10 };
		const row = statistics.measureRoi(rect, source, PIXELS, 0);
		close(row.mean, 10, 1e-9, 'mean without no-data pixels');
		assert.strictEqual(row.min, 10);
		assert.strictEqual(row.nonFiniteCount, 3);
		const points = statistics.measureRoi({ id: 'p', name: 'p', kind: 'point', points: [0, 0, 3, 0] }, source, PIXELS, 0);
		assert.strictEqual(points.mean, 10);
		assert.strictEqual(points.nonFiniteCount, 1);
		// Thresholds and the wand read the same exclusion from the scalar plane.
		const plane = types.toScalarPlane(source);
		assert.ok(Number.isNaN(plane[0]) && Number.isNaN(plane[1]) && plane[3] === 10);
	});

	await test('calibration scales area but never intensity', () => {
		const source = discImage(64, 64, 32, 32, 100, 7, 7);
		const roi = { id: 'a', name: 'a', kind: 'rect', x: 0, y: 0, width: 10, height: 10 };
		const micro = { pixelWidth: 0.5, pixelHeight: 0.25, unit: 'µm', origin: 'manual' };
		const row = statistics.measureRoi(roi, source, micro, 0);
		close(row.area, 100 * 0.5 * 0.25, 1e-9, 'calibrated area');
		close(row.mean, 7, 1e-9, 'mean must stay in raw units');
	});

	await test('circularity of a disc is near 1 and of a thin rectangle is small', () => {
		const disc = geometry.rasterizeRoi(
			{ id: 'a', name: 'a', kind: 'ellipse', x: 0, y: 0, width: 81, height: 81 }, 100, 100);
		const source = discImage(100, 100, 50, 50, 40);
		const discRow = statistics.measureRoi(
			{ id: 'a', name: 'a', kind: 'ellipse', x: 0, y: 0, width: 81, height: 81 }, source, PIXELS, 0);
		assert.ok(discRow.circularity > 0.9, `disc circularity ${discRow.circularity} should exceed 0.9`);
		void disc;

		const thin = statistics.measureRoi(
			{ id: 'b', name: 'b', kind: 'rect', x: 0, y: 0, width: 80, height: 4 }, source, PIXELS, 0);
		assert.ok(thin.circularity < 0.4, `thin rect circularity ${thin.circularity} should be well below 1`);
	});

	await test('line profile reports the values actually crossed', () => {
		const width = 20;
		const source = { width, height: 3, channels: 1, isFloat: true, typeMax: 255, data: new Float32Array(width * 3) };
		for (let x = 0; x < width; x++) { source.data[width + x] = x; }
		// Pixel i covers [i, i + 1), so the centres of row 1 lie at y = 1.5.
		const roi = { id: 'a', name: 'a', kind: 'line', points: [0.5, 1.5, width - 0.5, 1.5], lineWidth: 1 };
		const profile = statistics.sampleLineProfile(source, roi, 0);
		close(profile.value[0], 0, 1e-6, 'profile start');
		close(profile.value[profile.value.length - 1], width - 1, 1e-6, 'profile end');
	});

	await test('a line through the middle of a row reads only that row', () => {
		// A line drawn along the visible middle of row 2 averaged rows 2 and 3.
		const width = 10;
		const source = { width, height: 5, channels: 1, isFloat: true, typeMax: 255, data: new Float32Array(width * 5) };
		for (let x = 0; x < width; x++) { source.data[2 * width + x] = 100; }
		const roi = { id: 'a', name: 'a', kind: 'line', points: [0, 2.5, width, 2.5], lineWidth: 1 };
		const row = statistics.measureRoi(roi, source, PIXELS, 0);
		close(row.mean, 100, 1e-9, 'row mean');
		close(row.min, 100, 1e-9, 'row min');
	});

	await test('centroid of a symmetric ROI is its centre', () => {
		const source = discImage(40, 40, 20, 20, 5);
		const cal = { pixelWidth: 2, pixelHeight: 3, unit: 'µm', origin: 'manual' };
		const ellipse = statistics.measureRoi({ id: 'e', name: 'e', kind: 'ellipse', x: 10, y: 5, width: 16, height: 12 }, source, cal, 0);
		close(ellipse.centroidX, 18 * 2, 1e-9, 'ellipse centroid x');
		close(ellipse.centroidY, 11 * 3, 1e-9, 'ellipse centroid y');
		const pixel = statistics.measureRoi({ id: 'p', name: 'p', kind: 'rect', x: 7, y: 4, width: 1, height: 1 }, source, cal, 0);
		const point = statistics.measureRoi({ id: 'q', name: 'q', kind: 'point', points: [7, 4] }, source, cal, 0);
		assert.deepStrictEqual([point.centroidX, point.centroidY], [pixel.centroidX, pixel.centroidY]);
		close(pixel.centerOfMassX, 7.5 * 2, 1e-9, 'one-pixel centre of mass');
	});

	await test('profile distances follow non-square pixels', () => {
		// 2 units wide, 5 units tall: a vertical 10 px line is 50 units, a
		// horizontal 10 px leg 20, whatever the pixel distance says.
		const d = statistics.calibratedProfileDistances([0, 0, 0, 10, 10, 10], [0, 5, 10, 15, 20], 2, 5);
		assert.deepStrictEqual(Array.from(d), [0, 25, 50, 60, 70]);
	});

	await test('line length is calibrated', () => {
		const source = discImage(50, 50, 25, 25, 10);
		const roi = { id: 'a', name: 'a', kind: 'line', points: [0, 0, 30, 40] };
		const row = statistics.measureRoi(roi, source, { pixelWidth: 2, pixelHeight: 2, unit: 'µm', origin: 'manual' }, 0);
		close(row.length, 100, 1e-9, 'calibrated line length');
	});

	console.log('\n🎚️  Thresholding');

	await test('Otsu separates a clean bimodal image at the valley', async () => {
		const source = discImage(128, 128, 64, 64, 40, 200, 20);
		const histogram = await threshold.buildHistogram(source.data);
		const bin = await threshold.autoThresholdBin(histogram.counts, 'otsu');
		const value = threshold.thresholdValueFromBin(histogram, bin);
		assert.ok(value > 20 && value <= 200, `Otsu threshold ${value} should fall between the two modes`);
		// The cut must actually select the disc and nothing else.
		const mask = await threshold.globalThresholdMask(source.data, value, Infinity);
		let selected = 0;
		for (let i = 0; i < mask.length; i++) { if (mask[i]) { selected++; } }
		close(selected, Math.PI * 1600, 0.02, 'pixels selected by the Otsu cut');
	});

	await test('every auto-threshold method returns a value inside the data range', async () => {
		const source = discImage(96, 96, 48, 48, 25, 180, 30);
		const histogram = await threshold.buildHistogram(source.data);
		for (const method of threshold.THRESHOLD_METHODS) {
			const bin = await threshold.autoThresholdBin(histogram.counts, method.id);
			// -1 is the documented "no threshold found" answer and is acceptable
			// for the methods that require a genuinely bimodal histogram.
			if (bin < 0) { continue; }
			assert.ok(bin >= 0 && bin < 256, `${method.id} returned bin ${bin}`);
			const value = threshold.binToValue(histogram, bin);
			assert.ok(
				value >= histogram.min && value <= histogram.max,
				`${method.id} produced ${value}, outside [${histogram.min}, ${histogram.max}]`,
			);
		}
	});

	await test('subsampling the histogram does not move the chosen threshold', async () => {
		const source = discImage(256, 256, 128, 128, 70, 210, 15);
		const full = await threshold.buildHistogram(source.data, 1);
		const sampled = await threshold.buildHistogram(source.data, 7);
		const a = await threshold.autoThresholdBin(full.counts, 'otsu');
		const b = await threshold.autoThresholdBin(sampled.counts, 'otsu');
		assert.ok(Math.abs(a - b) <= 1, `threshold moved from bin ${a} to ${b} under subsampling`);
	});

	await test('stability curve finds a plateau on a clean image', async () => {
		const source = discImage(128, 128, 64, 64, 30, 200, 20);
		const histogram = await threshold.buildHistogram(source.data);
		const curve = await threshold.computeStabilityCurve(source.data, 128, 128, histogram, { samples: 48 });
		assert.ok(curve.points.length === 48);
		assert.ok(curve.plateauWidth > 3, `expected a broad plateau, got width ${curve.plateauWidth}`);
		const suggested = threshold.thresholdValueFromBin(histogram, curve.suggestedBin);
		assert.ok(suggested > 20 && suggested < 200, `suggested threshold ${suggested} is outside the gap`);
	});

	await test('a global method applied per window handles patchy illumination', async () => {
		// Two halves lit differently, with one object in each. The left object is
		// *darker* than the right half's background, so no single global cut can
		// catch both — this is the situation per-window thresholding exists for.
		const width = 128;
		const height = 128;
		const data = new Float32Array(width * height);
		let seed = 1;
		const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff) * 4; };
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) { data[y * width + x] = (x < 64 ? 20 : 120) + noise(); }
		}
		const stamp = (cx, cy, value) => {
			for (let y = cy - 9; y <= cy + 9; y++) {
				for (let x = cx - 9; x <= cx + 9; x++) {
					if ((x - cx) ** 2 + (y - cy) ** 2 <= 81) { data[y * width + x] = value + noise(); }
				}
			}
		};
		stamp(32, 64, 80);
		stamp(96, 64, 180);

		const expected = Math.PI * 81;
		const looksLikeObject = particle => Math.abs(particle.area - expected) / expected < 0.15;

		const histogram = await threshold.buildHistogram(data);
		const globalBin = await threshold.autoThresholdBin(histogram.counts, 'otsu');
		const globalMask = await threshold.globalThresholdMask(
			data, threshold.thresholdValueFromBin(histogram, globalBin), Infinity);
		const globalFound = await particles.analyzeParticles(globalMask, width, height, { minArea: 30 }, {});
		assert.ok(globalFound.particles.filter(looksLikeObject).length < 2,
			'a global cut was expected to fail here, so the comparison is meaningful');

		const localMask = await threshold.localAutoThresholdMask(data, width, height, {
			method: 'otsu', radius: 16, darkBackground: true,
		});
		const localFound = await particles.analyzeParticles(localMask, width, height, { minArea: 30 }, {});
		const objects = localFound.particles.filter(looksLikeObject);
		assert.strictEqual(objects.length, 2,
			`per-window Otsu should recover both objects, found ${objects.length} of ${localFound.particles.length} components`);
	});

	await test('per-window thresholding leaves uniform background alone', async () => {
		// The contrast guard: a window holding nothing but flat background has no
		// split to make, and every method above would otherwise invent one.
		const width = 96;
		const height = 96;
		const data = new Float32Array(width * height);
		let seed = 7;
		const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff) * 3; };
		for (let i = 0; i < data.length; i++) { data[i] = 40 + noise(); }
		for (let y = 40; y < 56; y++) {
			for (let x = 40; x < 56; x++) { data[y * width + x] = 200; }
		}

		const mask = await threshold.localAutoThresholdMask(data, width, height, {
			method: 'otsu', radius: 12, darkBackground: true,
		});
		let selected = 0;
		for (let i = 0; i < mask.length; i++) { if (mask[i]) { selected++; } }
		// The planted square is 256 px; anything far above that means background
		// windows were split.
		assert.ok(selected < 700, `background was carved up: ${selected} px selected for a 256 px object`);
		assert.ok(selected >= 200, `the object itself was lost: only ${selected} px selected`);
	});

	await test('every global method survives being applied per window', async () => {
		const source = discImage(96, 96, 48, 48, 20, 190, 25);
		for (const method of threshold.THRESHOLD_METHODS) {
			const mask = await threshold.localAutoThresholdMask(source.data, 96, 96, {
				method: method.id, radius: 12, darkBackground: true,
			});
			assert.strictEqual(mask.length, 96 * 96, `${method.id} returned a wrong-sized mask`);
			let selected = 0;
			for (let i = 0; i < mask.length; i++) { if (mask[i]) { selected++; } }
			// A method that selects everything or nothing everywhere would mean the
			// per-window path silently degenerated.
			assert.ok(selected < mask.length, `${method.id} selected the entire image`);
		}
	});

	await test('local adaptive thresholding beats a global one under a gradient', async () => {
		// Background ramps from 0 to 150 across the frame; two objects sit 60
		// above their local background. No single global value can catch both.
		const width = 128;
		const height = 128;
		const data = new Float32Array(width * height);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				data[y * width + x] = (x / width) * 150;
			}
		}
		const stamp = (cx, cy) => {
			for (let y = cy - 8; y <= cy + 8; y++) {
				for (let x = cx - 8; x <= cx + 8; x++) {
					if ((x - cx) ** 2 + (y - cy) ** 2 <= 64) { data[y * width + x] += 60; }
				}
			}
		};
		stamp(24, 64);
		stamp(104, 64);

		const histogram = await threshold.buildHistogram(data);
		const globalBin = await threshold.autoThresholdBin(histogram.counts, 'otsu');
		const globalMask = await threshold.globalThresholdMask(data, threshold.thresholdValueFromBin(histogram, globalBin), Infinity);
		const globalObjects = await particles.analyzeParticles(globalMask, width, height, { minArea: 20 }, {});

		const localMask = await threshold.localThresholdMask(data, width, height, {
			method: 'sauvola', radius: 12, k: 0.25, darkBackground: true,
		});
		const localObjects = await particles.analyzeParticles(localMask, width, height, { minArea: 20 }, {});

		assert.strictEqual(localObjects.particles.length, 2,
			`Sauvola should find both objects and nothing else, found ${localObjects.particles.length}`);
		// Both must be the planted discs (~pi*64 px), not one object plus debris.
		for (const particle of localObjects.particles) {
			close(particle.area, Math.PI * 64, 0.05, 'Sauvola object area');
		}
		// The control: a global cut on this ramp swallows the bright half of the
		// background, so at least one "object" is far larger than a planted disc.
		// (It happens to also produce two components, which is why the count
		// alone would not show the failure.)
		const largestGlobal = globalObjects.particles.reduce((a, b) => (a.area > b.area ? a : b));
		assert.ok(largestGlobal.area > Math.PI * 64 * 10,
			'the global threshold was expected to fail on this gradient, so the comparison is meaningful');
	});

	console.log('\n🔬 Particles');

	await test('connected components counts planted objects', async () => {
		const width = 100;
		const height = 100;
		const mask = new Uint8Array(width * height);
		const stamp = (cx, cy, r) => {
			for (let y = cy - r; y <= cy + r; y++) {
				for (let x = cx - r; x <= cx + r; x++) {
					if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) { mask[y * width + x] = 1; }
				}
			}
		};
		stamp(20, 20, 8);
		stamp(70, 20, 8);
		stamp(20, 70, 8);
		stamp(70, 70, 12);

		const result = await particles.labelComponents(mask, width, height, 8);
		assert.strictEqual(result.count, 4);
		const extracted = particles.extractParticles(result);
		assert.strictEqual(extracted.length, 4);
		// The largest planted disc must come out largest.
		const largest = extracted.reduce((a, b) => (a.area > b.area ? a : b));
		close(largest.area, Math.PI * 144, 0.1, 'largest particle area');
	});

	await test('size and edge filters drop the right objects', async () => {
		const width = 60;
		const height = 60;
		const mask = new Uint8Array(width * height);
		// One large interior blob, one tiny speck, one blob on the border.
		for (let y = 20; y < 40; y++) { for (let x = 20; x < 40; x++) { mask[y * width + x] = 1; } }
		mask[5 * width + 50] = 1;
		for (let y = 0; y < 10; y++) { mask[y * width + 0] = 1; }

		const all = await particles.analyzeParticles(mask, width, height, {}, {});
		assert.strictEqual(all.particles.length, 3);

		const filtered = await particles.analyzeParticles(mask, width, height, { minArea: 5, excludeEdges: true }, {});
		assert.strictEqual(filtered.particles.length, 1);
		assert.strictEqual(filtered.rejected.tooSmall, 1);
		assert.strictEqual(filtered.rejected.edge, 1);
	});

	await test('hole filling closes an interior gap', async () => {
		const width = 30;
		const height = 30;
		const mask = new Uint8Array(width * height);
		for (let y = 5; y < 25; y++) { for (let x = 5; x < 25; x++) { mask[y * width + x] = 1; } }
		for (let y = 12; y < 18; y++) { for (let x = 12; x < 18; x++) { mask[y * width + x] = 0; } }
		const filled = await particles.fillMaskHoles(mask, width, height);
		let count = 0;
		for (let i = 0; i < filled.length; i++) { if (filled[i]) { count++; } }
		assert.strictEqual(count, 400, 'the 6x6 hole should be filled back in');
	});

	await test('with holes filled, an object inside another\'s hole is not counted twice', async () => {
		// A ring with a dot in its hole: ImageJ's "Include holes" measures the
		// ring's filled area, which already holds the dot, and not the dot.
		const width = 20;
		const height = 20;
		const mask = new Uint8Array(width * height);
		for (let y = 3; y < 16; y++) { for (let x = 3; x < 16; x++) { mask[y * width + x] = 1; } }
		for (let y = 5; y < 14; y++) { for (let x = 5; x < 14; x++) { mask[y * width + x] = 0; } }
		mask[9 * width + 9] = 1;
		const plain = await particles.analyzeParticles(mask, width, height, {});
		assert.strictEqual(plain.particles.length, 2, 'ring and dot are separate objects');
		const filled = await particles.analyzeParticles(mask, width, height, { fillHoles: true });
		assert.deepStrictEqual(filled.particles.map(p => p.area), [169], 'the dot was counted inside and beside the ring');
		assert.strictEqual(filled.rejected.enclosed, 1);
		// A four-connected diamond of corner-touching pixels encloses nothing.
		const diamond = new Uint8Array(9);
		[1, 3, 5, 7].forEach(i => { diamond[i] = 1; });
		assert.strictEqual((await particles.fillMaskHoles(diamond, 3, 3, 4))[4], 0, 'a 4-connected object left open at its corners');
		assert.strictEqual((await particles.fillMaskHoles(diamond, 3, 3, 8))[4], 1);
	});

	await test('distance transform peaks at the centre of a disc', async () => {
		const width = 64;
		const height = 64;
		const mask = new Uint8Array(width * height);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				if ((x - 32) ** 2 + (y - 32) ** 2 <= 400) { mask[y * width + x] = 1; }
			}
		}
		const distance = await particles.distanceTransform(mask, width, height);
		// Squared distance, so the centre of a radius-20 disc is near 400.
		close(Math.sqrt(distance[32 * width + 32]), 20, 0.1, 'peak distance');
	});

	await test('watershed splits two overlapping discs into two objects', async () => {
		const width = 120;
		const height = 80;
		const mask = new Uint8Array(width * height);
		const stamp = (cx, cy, r) => {
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) { mask[y * width + x] = 1; }
				}
			}
		};
		stamp(45, 40, 25);
		stamp(75, 40, 25);

		const joined = await particles.analyzeParticles(mask, width, height, { minArea: 50 }, {});
		assert.strictEqual(joined.particles.length, 1, 'the two discs overlap, so they start as one object');

		const split = await particles.analyzeParticles(mask, width, height, { minArea: 50 }, { watershed: true });
		assert.strictEqual(split.particles.length, 2, `watershed produced ${split.particles.length} objects`);
	});

	await test('intensity maxima split cells that touch without pinching', async () => {
		// Two bright nuclei sharing a flat border: the union is a single rounded
		// rectangle, so a distance-transform watershed sees one object. Only the
		// two intensity peaks distinguish them — this is the case ImageJ solves
		// with Find Maxima plus an AND in the Image Calculator.
		const width = 120;
		const height = 60;
		const plane = new Float32Array(width * height).fill(10);
		const mask = new Uint8Array(width * height);
		for (let y = 10; y < 50; y++) {
			for (let x = 10; x < 110; x++) {
				mask[y * width + x] = 1;
				// Two Gaussian-ish peaks at x = 35 and x = 85.
				const a = 120 * Math.exp(-(((x - 35) ** 2) / 200 + ((y - 30) ** 2) / 200));
				const b = 120 * Math.exp(-(((x - 85) ** 2) / 200 + ((y - 30) ** 2) / 200));
				plane[y * width + x] = 10 + a + b;
			}
		}

		const byShape = await particles.analyzeParticles(mask, width, height, { minArea: 50 }, { split: 'shape' });
		assert.strictEqual(byShape.particles.length, 1,
			'a flat-bordered pair has no shape saddle, so this control must find one object');

		const byIntensity = await particles.analyzeParticles(mask, width, height, { minArea: 50 }, {
			split: 'intensity', prominence: 30, plane,
		});
		assert.strictEqual(byIntensity.particles.length, 2,
			`intensity maxima should separate the two nuclei, got ${byIntensity.particles.length}`);
	});

	await test('prominence controls how many centres are accepted', () => {
		const width = 100;
		const height = 40;
		const plane = new Float32Array(width * height).fill(0);
		const mask = new Uint8Array(width * height).fill(1);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				// Three peaks: two tall, one lesser bump between them. The bump's
				// *prominence* is its height above the saddle joining it to a
				// taller peak — about 21 here — not its absolute height of 40.
				// Confusing the two is the usual reason a prominence value
				// behaves unexpectedly.
				const a = 100 * Math.exp(-((x - 20) ** 2) / 120);
				const b = 100 * Math.exp(-((x - 80) ** 2) / 120);
				const c = 40 * Math.exp(-((x - 50) ** 2) / 120);
				plane[y * width + x] = a + b + c;
			}
		}

		const lenient = particles.countIntensityMaxima(plane, mask, width, height, 10);
		const strict = particles.countIntensityMaxima(plane, mask, width, height, 40);
		assert.strictEqual(lenient, 3, `a prominence below the bump's should keep it, got ${lenient}`);
		assert.strictEqual(strict, 2, `a prominence above it should keep only the two real peaks, got ${strict}`);
		// Monotone: raising the prominence can only ever merge, never split.
		let previous = Infinity;
		for (const prominence of [1, 5, 10, 20, 30, 50, 80]) {
			const count = particles.countIntensityMaxima(plane, mask, width, height, prominence);
			assert.ok(count <= previous, `count rose from ${previous} to ${count} at prominence ${prominence}`);
			previous = count;
		}
	});

	await test('the maximum-area filter drops merged clumps', async () => {
		const width = 80;
		const height = 40;
		const mask = new Uint8Array(width * height);
		// One small object and one large one.
		for (let y = 5; y < 10; y++) { for (let x = 5; x < 10; x++) { mask[y * width + x] = 1; } }
		for (let y = 15; y < 35; y++) { for (let x = 40; x < 70; x++) { mask[y * width + x] = 1; } }

		const all = await particles.analyzeParticles(mask, width, height, {}, {});
		assert.strictEqual(all.particles.length, 2);

		const capped = await particles.analyzeParticles(mask, width, height, { maxArea: 100 }, {});
		assert.strictEqual(capped.particles.length, 1);
		assert.strictEqual(capped.rejected.tooLarge, 1);
	});

	await test('the summary reports n, mean, SD and SEM per measured column', () => {
		const rows = [
			{ roiId: '1', roiName: 'A', roiKind: 'mask', channel: 0, area: 10, mean: 100 },
			{ roiId: '2', roiName: 'B', roiKind: 'mask', channel: 0, area: 20, mean: 110 },
			{ roiId: '3', roiName: 'C', roiKind: 'mask', channel: 0, area: 30, mean: 120 },
		];
		const summary = roiIo.summarizeRows(rows);
		const byColumn = new Map(summary.map(entry => [entry.column, entry.summary]));

		assert.ok(byColumn.has('area') && byColumn.has('mean'));
		// Identifier-like columns must not be averaged.
		assert.ok(!byColumn.has('channel'), 'channel is an index, not a measurement');
		assert.ok(!byColumn.has('roiName'));

		const area = byColumn.get('area');
		assert.strictEqual(area.n, 3);
		close(area.mean, 20, 1e-9, 'summary mean');
		close(area.stdDev, 10, 1e-9, 'summary SD');
		close(area.sem, 10 / Math.sqrt(3), 1e-9, 'summary SEM');
		close(area.min, 10, 1e-9, 'summary min');
		close(area.max, 30, 1e-9, 'summary max');
	});

	await test('the mask outline does not stop the first time it passes its start pixel', () => {
		// A thin "Λ": the trace leaves the apex down one leg, comes back over the
		// apex and must still walk the other leg.
		const rows = ['..#..', '.#.#.', '#...#'];
		const width = 5;
		const mask = new Uint8Array(15);
		rows.forEach((row, y) => [...row].forEach((c, x) => { if (c === '#') { mask[y * width + x] = 1; } }));
		const contour = geometry.maskContour({ x: 0, y: 0, width, height: 3, mask });
		const visited = new Set();
		for (let i = 0; i < contour.length; i += 2) { visited.add(`${contour[i]},${contour[i + 1]}`); }
		for (const pixel of ['2,0', '1,1', '0,2', '3,1', '4,2']) { assert.ok(visited.has(pixel), `outline misses ${pixel}`); }
		assert.strictEqual(contour.length / 2, 8);
	});

	console.log('\n🪄 Interactive segmentation');

	await test('region growing selects the planted disc and nothing else', () => {
		const source = discImage(128, 128, 64, 64, 30, 200, 20);
		const region = segmentation.growRegion(source.data, 128, 128, 64, 64, { tolerance: 10 });
		close(region.count, Math.PI * 900, 0.02, 'grown region area');
	});

	await test('automatic tolerance finds the object without being told a number', () => {
		// A little noise, so the automatic path has something realistic to work
		// against rather than a perfectly flat plateau.
		const source = discImage(128, 128, 64, 64, 25, 200, 20);
		for (let i = 0; i < source.data.length; i++) { source.data[i] += (Math.sin(i * 12.9898) * 43758.5453 % 1) * 3; }
		const region = segmentation.growRegionAuto(source.data, 128, 128, 64, 64);
		const expected = Math.PI * 625;
		assert.ok(
			region.count > expected * 0.7 && region.count < expected * 1.4,
			`auto region ${region.count} px is not close to the planted ${Math.round(expected)} px disc`,
		);
	});

	await test('automatic tolerance never picks a region that leaked to the cap', () => {
		// A cone with no edge: every tolerance grows the region a little until
		// it spills into the background. The capped, leaked candidates all have
		// the same area and used to win the flatness score as half the image.
		const width = 128;
		const data = new Float32Array(width * width);
		for (let y = 0; y < width; y++) {
			for (let x = 0; x < width; x++) {
				const i = y * width + x;
				data[i] = Math.max(20, 200 - Math.hypot(x - 64, y - 64) * 4) + (Math.sin(i * 12.9898) * 43758.5453 % 1) * 3;
			}
		}
		const region = segmentation.growRegionAuto(data, width, width, 64, 64);
		assert.ok(region.count > 0 && region.count < width * width / 2, `auto region ${region.count} px reached the cap`);
	});

	await test('region growing cannot run away across the whole image', () => {
		const source = discImage(64, 64, 32, 32, 100, 50, 50);
		const region = segmentation.growRegion(source.data, 64, 64, 10, 10, {
			tolerance: 1e6, maxAreaFraction: 0.25,
		});
		assert.ok(region.count <= 64 * 64 * 0.25 + 1, `region grew to ${region.count}, past the cap`);
	});

	await test('livewire follows an edge from the first click to the second', () => {
		// A U-shaped edge: the straight line between the arms crosses flat
		// ground, so the cheapest path runs down one arm, along the bottom and
		// up the other.
		const width = 80;
		const height = 60;
		const onU = (x, y) => (x === 20 && y <= 40) || (x === 60 && y <= 40) || (y === 40 && x >= 20 && x <= 60);
		const gradient = new Float32Array(width * height);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) { gradient[y * width + x] = onU(x, y) ? 10 : 0.1; }
		}
		gradient[3 * width + 70] = NaN;
		const path = segmentation.traceBoundary(gradient, width, height, 20, 5, 60, 5);
		assert.deepStrictEqual(path.slice(0, 2), [20, 5], 'path starts at the first click as (x, y)');
		assert.deepStrictEqual(path.slice(-2), [60, 5], 'path ends at the second click');
		for (let i = 0; i < path.length; i += 2) {
			assert.ok(onU(path[i], path[i + 1]), `point ${path[i]},${path[i + 1]} leaves the edge`);
			if (i > 0) {
				assert.ok(Math.max(Math.abs(path[i] - path[i - 2]), Math.abs(path[i + 1] - path[i - 1])) === 1, 'path steps one pixel');
			}
		}
		assert.strictEqual(path.length / 2, 35 + 40 + 35 - 1);
	});

	await test('the brush paints and erases', () => {
		const start = { x: 10, y: 10, width: 1, height: 1, mask: new Uint8Array([0]) };
		const painted = segmentation.brushStroke(start, 20, 20, 5, false, 100, 100);
		assert.ok(painted.count > 50, `brush painted only ${painted.count} px`);
		const erased = segmentation.brushStroke(painted, 20, 20, 5, true, 100, 100);
		assert.strictEqual(erased.count, 0);
	});

	await test('a fast brush drag paints a continuous stroke', () => {
		// One pointer event at each end of a 50 px drag with a radius-3 brush:
		// the stroke must cover the whole segment, not two dots.
		const start = segmentation.brushStroke({ x: 10, y: 10, width: 1, height: 1, mask: new Uint8Array([0]) }, 10, 10, 3, false, 100, 100);
		const stroke = segmentation.brushStroke(start, 60, 10, 3, false, 100, 100, 10, 10);
		for (let x = 10; x <= 60; x++) {
			assert.strictEqual(stroke.mask[(10 - stroke.y) * stroke.width + (x - stroke.x)], 1, `gap at x=${x}`);
		}
		close(stroke.count, 51 * 7 + Math.PI * 9 - 7, 0.08, 'capsule area');
		const erased = segmentation.brushStroke(stroke, 60, 10, 3.5, true, 100, 100, 10, 10);
		assert.strictEqual(erased.count, 0, 'an erase drag along the same line clears it');
	});

	await test('Gaussian blur ignores NaN instead of spreading it', async () => {
		const width = 16;
		const data = new Float32Array(width * width).fill(10);
		data[8 * width + 8] = NaN;
		const blurred = await segmentation.gaussianBlur(data, width, width, 1.5);
		close(blurred[0], 10, 1e-6, 'far from the NaN');
		assert.ok(Number.isFinite(blurred[8 * width + 7]), 'the NaN leaked into its neighbour');
	});

	console.log('\n💾 Interop and persistence');

	await test('ImageJ .roi round-trips a polygon', () => {
		const roi = {
			id: 'a', name: 'Cell 3', kind: 'polygon',
			points: [10, 20, 60, 25, 55, 70, 12, 65],
		};
		const encoded = imagej.encodeImageJRoi(roi);
		assert.ok(encoded, 'encoding produced no bytes');
		const decoded = imagej.decodeImageJRoi(encoded);
		assert.ok(decoded, 'decoding failed');
		assert.strictEqual(decoded.roi.kind, 'polygon');
		assert.strictEqual(decoded.roi.name, 'Cell 3');
		assert.strictEqual(decoded.roi.points.length, roi.points.length);
		for (let i = 0; i < roi.points.length; i++) {
			close(decoded.roi.points[i], roi.points[i], 1e-5, `vertex ${i}`);
		}
	});

	await test('ImageJ .roi round-trips rectangles, ellipses, lines and points', () => {
		const cases = [
			{ id: 'r', name: 'r', kind: 'rect', x: 5, y: 7, width: 40, height: 25 },
			{ id: 'e', name: 'e', kind: 'ellipse', x: 3, y: 4, width: 20, height: 30 },
			{ id: 'l', name: 'l', kind: 'line', points: [1, 2, 30, 40], lineWidth: 3 },
			{ id: 'p', name: 'p', kind: 'point', points: [5, 5, 10, 12, 20, 3] },
		];
		for (const roi of cases) {
			const decoded = imagej.decodeImageJRoi(imagej.encodeImageJRoi(roi));
			assert.ok(decoded, `${roi.kind} failed to decode`);
			assert.strictEqual(decoded.roi.kind, roi.kind, `${roi.kind} changed kind`);
			if (roi.x !== undefined) {
				assert.strictEqual(decoded.roi.x, roi.x, `${roi.kind} x`);
				assert.strictEqual(decoded.roi.width, roi.width, `${roi.kind} width`);
			}
			if (roi.points) {
				assert.strictEqual(decoded.roi.points.length, roi.points.length, `${roi.kind} point count`);
			}
		}
	});

	await test('ImageJ .roi keeps fractional boxes, astral names, and refuses 16-bit overflow', () => {
		// ImageJ's RoiEncoder writes sub-pixel rectangles and ovals as floats in
		// the line slots; rounding them moved a 0.5 px box by half a pixel.
		for (const kind of ['rect', 'ellipse']) {
			const roi = { id: kind, name: 'cell 🧫 µm', kind, x: 10.25, y: 3.5, width: 7.75, height: 12.125 };
			const bytes = imagej.encodeImageJRoi(roi);
			const decoded = imagej.decodeImageJRoi(bytes).roi;
			assert.deepStrictEqual([decoded.x, decoded.y, decoded.width, decoded.height], [10.25, 3.5, 7.75, 12.125], `${kind} box`);
			assert.strictEqual(decoded.name, 'cell 🧫 µm', `${kind} name: a code point above U+FFFF lost its low surrogate`);
			// Readers without sub-pixel support still find the rounded bounds.
			const view = new DataView(bytes.buffer);
			assert.deepStrictEqual([view.getInt16(10), view.getInt16(8), view.getInt16(14), view.getInt16(12)], [10, 4, 18, 16]);
		}
		const points = [];
		for (let i = 0; i < 70000; i++) { points.push(i % 1000, Math.floor(i / 1000)); }
		assert.strictEqual(imagej.encodeImageJRoi({ id: 'big', name: 'big', kind: 'polygon', points }), null,
			'a 70000-vertex count wrapped to 4464 in the 16-bit field');
	});

	await test('a rotated rectangle is exported to ImageJ as its rotated outline', () => {
		// ImageJ rectangles are axis-aligned; it was written without its angle.
		const roi = { id: 'r', name: 'r', kind: 'rect', x: 10, y: 10, width: 20, height: 6, angle: Math.PI / 6 };
		const decoded = imagej.decodeImageJRoi(imagej.encodeImageJRoi(roi));
		assert.strictEqual(decoded.roi.kind, 'polygon');
		const corners = geometry.roiOutline(roi);
		assert.strictEqual(decoded.roi.points.length, corners.length);
		for (let i = 0; i < corners.length; i++) { close(decoded.roi.points[i], corners[i], 1e-5, `corner ${i}`); }
		const ellipse = imagej.decodeImageJRoi(imagej.encodeImageJRoi({ ...roi, kind: 'ellipse' }));
		assert.strictEqual(ellipse.roi.kind, 'polygon', 'rotated ellipse');
	});

	await test('a hyperstack ROI says its plane position is not applied', () => {
		// Written by roifile: RECT 4,5-14,9 with c=2, z=3, t=1 in header 2.
		const bytes = Uint8Array.from(Buffer.from(
			'SW91dADlAQAABQAEAAkADgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAACAAAAAwAAAAEAAACAAAAAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAcABvAHM=',
			'base64'));
		const decoded = imagej.decodeImageJRoi(bytes);
		assert.deepStrictEqual([decoded.roi.kind, decoded.roi.x, decoded.roi.width], ['rect', 4, 10]);
		assert.ok(decoded.notes.some(note => /C 2, Z 3, T 1/.test(note)), decoded.notes.join(' '));
	});

	await test('a RoiSet.zip written here reads back with every ROI', () => {
		const rois = [
			{ id: '1', name: 'A', kind: 'rect', x: 0, y: 0, width: 10, height: 10 },
			{ id: '2', name: 'B', kind: 'polygon', points: [0, 0, 20, 0, 20, 20] },
			{ id: '3', name: 'C', kind: 'line', points: [0, 0, 5, 5] },
		];
		const { bytes, exported } = imagej.exportImageJRois(rois, () => []);
		assert.strictEqual(exported, 3);
		const imported = imagej.importImageJRois(bytes, 'RoiSet.zip');
		assert.strictEqual(imported.length, 3);
		const names = imported.map(entry => entry.roi.name).sort();
		assert.deepStrictEqual(names, ['A', 'B', 'C']);
	});

	await test('damaged ImageJ ROIs import as finite, non-negative shapes', () => {
		// Inverted bounds: top and bottom swapped in the header.
		const rect = imagej.encodeImageJRoi({ id: 'r', name: 'r', kind: 'rect', x: 4, y: 5, width: 10, height: 6 });
		const view = new DataView(rect.buffer, rect.byteOffset, rect.byteLength);
		const [top, bottom] = [view.getInt16(8, false), view.getInt16(12, false)];
		view.setInt16(8, bottom, false);
		view.setInt16(12, top, false);
		const box = imagej.decodeImageJRoi(rect);
		assert.deepStrictEqual([box.roi.x, box.roi.y, box.roi.width, box.roi.height], [4, 5, 10, 6]);
		assert.ok(box.notes.some(note => /inverted/.test(note)), box.notes.join(' '));

		// A NaN sub-pixel coordinate falls back to the whole-pixel list.
		const points = [1.5, 2.5, 30.25, 4, 5, 60.75];
		const polygon = imagej.encodeImageJRoi({ id: 'p', name: 'p', kind: 'polygon', points });
		const polygonView = new DataView(polygon.buffer, polygon.byteOffset, polygon.byteLength);
		assert.ok(polygonView.getUint16(50, false) & 128, 'written with sub-pixel coordinates');
		polygonView.setUint32(64 + 3 * 4, 0x7fc00000, false);
		const decoded = imagej.decodeImageJRoi(polygon);
		assert.strictEqual(decoded.roi.points.length, points.length);
		assert.ok(decoded.roi.points.every(Number.isFinite), decoded.roi.points.join(','));
		assert.ok(decoded.notes.some(note => /Sub-pixel/.test(note)), decoded.notes.join(' '));

		// A line has no whole-pixel copy, so a NaN end point drops it.
		const line = imagej.encodeImageJRoi({ id: 'l', name: 'l', kind: 'line', points: [1, 2, 3, 4], lineWidth: 1 });
		new DataView(line.buffer, line.byteOffset, line.byteLength).setUint32(18, 0x7f800000, false);
		assert.strictEqual(imagej.decodeImageJRoi(line), null);
	});

	await test('non-ImageJ bytes are rejected rather than misread', () => {
		assert.strictEqual(imagej.decodeImageJRoi(new Uint8Array(128)), null);
		assert.strictEqual(imagej.importImageJRois(new Uint8Array([1, 2, 3]), 'x.roi').length, 0);
	});

	await test('mask run-length encoding round-trips', () => {
		const mask = new Uint8Array(100);
		for (let i = 10; i < 40; i++) { mask[i] = 1; }
		for (let i = 70; i < 95; i++) { mask[i] = 1; }
		const runs = roiIo.encodeMaskRuns(mask);
		const decoded = roiIo.decodeMaskRuns(runs, mask.length);
		assert.deepStrictEqual(Array.from(decoded), Array.from(mask));
	});

	await test('the ROI sidecar round-trips including a mask ROI', () => {
		const mask = new Uint8Array(25);
		mask.fill(1, 6, 19);
		const rois = [
			{ id: '1', name: 'Rect', kind: 'rect', x: 1, y: 2, width: 3, height: 4 },
			{ id: '2', name: 'Object', kind: 'mask', x: 10, y: 10, width: 5, height: 5, mask },
		];
		const sidecar = roiIo.buildSidecar(rois, PIXELS, { image: 'a.tif' });
		const parsed = roiIo.parseSidecar(JSON.stringify(sidecar));
		assert.strictEqual(parsed.warnings.length, 0);
		assert.strictEqual(parsed.rois.length, 2);
		assert.deepStrictEqual(Array.from(parsed.rois[1].mask), Array.from(mask));
	});

	await test('a corrupt sidecar reports a warning instead of throwing', () => {
		const parsed = roiIo.parseSidecar('{ not json');
		assert.strictEqual(parsed.rois.length, 0);
		assert.ok(parsed.warnings.length > 0);
	});

	await test('sidecar entries that cannot be measured are skipped with a warning', () => {
		// Hand-edited or script-written entries measured as NaN or nothing at all.
		const rois = [
			{ id: '1', name: 'ok', kind: 'rect', x: 1, y: 2, width: 3, height: 4, angle: 0.2 },
			{ id: '2', name: 'unknown kind', kind: 'banana', x: 1 },
			{ id: '3', name: 'no box', kind: 'rect' },
			{ id: '4', name: 'string x', kind: 'ellipse', x: 'NaN', y: 2, width: 3, height: 4 },
			{ id: '5', name: 'negative', kind: 'ellipse', x: 2, y: 2, width: -5, height: 4 },
			{ id: '6', name: 'no points', kind: 'polygon' },
			{ id: '7', name: 'one end', kind: 'line', points: [0, 0] },
			{ id: '8', name: 'bad runs', kind: 'mask', x: 0, y: 0, width: 4, height: 4, maskRuns: 'x' },
			{ id: '9', name: 'line', kind: 'line', points: [0, 0, 5, 5] },
		];
		const parsed = roiIo.parseSidecar(JSON.stringify({ version: 1, rois }));
		assert.deepStrictEqual(parsed.rois.map(roi => roi.name), ['ok', 'line']);
		assert.strictEqual(parsed.warnings.length, 7);
	});

	await test('a sidecar cannot declare a giant mask or an unusable calibration', () => {
		// 1e6 x 1e6 was a RangeError that lost the whole file; 30000 x 30000
		// reserved 900 MB for a mistyped width.
		const rois = [
			{ id: '1', name: 'huge', kind: 'mask', x: 0, y: 0, width: 1e6, height: 1e6, maskRuns: [0, 4] },
			{ id: '2', name: 'large', kind: 'mask', x: 0, y: 0, width: 30000, height: 30000, maskRuns: [0, 4] },
			{ id: '3', name: 'small', kind: 'mask', x: 0, y: 0, width: 2, height: 2, maskRuns: [0, 4] },
		];
		const parsed = roiIo.parseSidecar(JSON.stringify({
			version: 1, rois, calibration: { pixelWidth: 0, pixelHeight: 'x', unit: 'µm', origin: 'manual' },
		}));
		assert.deepStrictEqual(parsed.rois.map(roi => roi.name), ['small']);
		assert.strictEqual(parsed.calibration, undefined);
		assert.ok(parsed.warnings.some(warning => /calibration/.test(warning)), parsed.warnings.join(' '));
		const calibration = { pixelWidth: 0.5, pixelHeight: 0.25, unit: 'µm', origin: 'manual' };
		assert.deepStrictEqual(
			roiIo.parseSidecar(JSON.stringify({ version: 1, rois: [], calibration })).calibration, calibration);
	});

	console.log('\n📤 Export');

	await test('CSV export is long-form with provenance on every row', () => {
		const rows = [
			{ roiId: '1', roiName: 'A', roiKind: 'rect', channel: 0, area: 100, mean: 12.5 },
			{ roiId: '2', roiName: 'B', roiKind: 'rect', channel: 0, area: 200, mean: 25 },
		];
		const text = roiIo.rowsToDelimitedText(rows, {
			fileName: 'sample.tif', unit: 'µm', pixelWidth: 0.5, pixelHeight: 0.5,
			calibrationOrigin: 'ome', thresholdMethod: 'otsu',
		});
		const lines = text.trim().split('\n');
		assert.strictEqual(lines.length, 3, 'header plus one row per ROI');
		assert.ok(lines[0].includes('thresholdMethod'), 'provenance columns are missing');
		assert.ok(lines[1].includes('otsu') && lines[2].includes('otsu'),
			'provenance must repeat on every row so exports concatenate');
	});

	await test('German CSV uses a comma decimal mark and a semicolon separator', () => {
		const rows = [{ roiId: '1', roiName: 'A', roiKind: 'rect', channel: 0, area: 412.7 }];
		const text = roiIo.rowsToDelimitedText(rows, {
			unit: 'px', pixelWidth: 1, pixelHeight: 1, calibrationOrigin: 'none',
		}, { delimiter: ';', decimal: ',' });
		assert.ok(text.includes('412,7'), 'the decimal mark was not converted');
		assert.ok(!text.includes('412.7'), 'a dot decimal survived, which German Excel reads as a date');
	});

	await test('small values keep their significant digits and CR-bearing names are quoted', () => {
		const rows = [
			{ roiId: '1', roiName: 'a\rb', roiKind: 'rect', channel: 0, mean: 0.000123456789 },
			{ roiId: '2', roiName: 'c', roiKind: 'rect', channel: 0, mean: 0.0512345678 },
		];
		const text = roiIo.rowsToDelimitedText(rows, {
			unit: 'px', pixelWidth: 1, pixelHeight: 1, calibrationOrigin: 'none',
		}, { precision: 6 });
		assert.ok(text.includes('0.000123457'), `six decimals kept three digits of 0.000123456789:\n${text}`);
		assert.ok(text.includes('0.0512346'), 'six decimals kept five digits of 0.0512345678');
		assert.ok(text.includes('"a\rb"'), 'a bare carriage return splits the record in RFC 4180 readers');
	});

	await test('non-finite values export as text, never as zero', () => {
		const rows = [{ roiId: '1', roiName: 'A', roiKind: 'rect', channel: 0, mean: NaN, max: Infinity }];
		const text = roiIo.rowsToDelimitedText(rows, {
			unit: 'px', pixelWidth: 1, pixelHeight: 1, calibrationOrigin: 'none',
		});
		assert.ok(text.includes('NaN'), 'NaN was not preserved');
		assert.ok(text.includes('Inf'), 'Infinity was not preserved');
	});

	await test('a multi-image export carries each row\'s own provenance', () => {
		// The trap this guards against: repeating the currently open image's
		// scale and threshold on rows measured from a different one looks
		// authoritative and is wrong.
		const rows = [
			{ roiId: '1', roiName: 'A', roiKind: 'mask', channel: 0, area: 10, fileName: 'a.tif' },
			{ roiId: '2', roiName: 'B', roiKind: 'mask', channel: 0, area: 20, fileName: 'b.tif' },
		];
		const perImage = {
			'a.tif': {
				provenance: {
					fileName: 'a.tif', unit: 'µm', pixelWidth: 0.5, pixelHeight: 0.5,
					calibrationOrigin: 'ome', thresholdMethod: 'otsu',
				},
				extras: { condition: 'control' },
			},
			'b.tif': {
				provenance: {
					fileName: 'b.tif', unit: 'µm', pixelWidth: 0.25, pixelHeight: 0.25,
					calibrationOrigin: 'ome', thresholdMethod: 'li',
				},
				extras: { condition: 'treated' },
			},
		};

		const text = roiIo.rowsToDelimitedText(rows, perImage['a.tif'].provenance, {
			provenanceForRow: row => perImage[row.fileName].provenance,
			extraColumnsForRow: row => perImage[row.fileName].extras,
		});
		const lines = text.trim().split('\n');
		assert.strictEqual(lines.length, 3);
		assert.ok(lines[1].includes('otsu') && lines[1].includes('control'), `row 1 lost its own provenance: ${lines[1]}`);
		assert.ok(lines[2].includes('li') && lines[2].includes('treated'), `row 2 got the wrong provenance: ${lines[2]}`);
		assert.ok(!lines[2].includes('otsu'), 'row 2 inherited the other image\'s threshold');
		// Each image's own pixel size has to travel too, or areas are not
		// comparable across the table.
		assert.ok(lines[1].includes('0.5') && lines[2].includes('0.25'), 'per-image calibration was lost');
	});

	await test('grouping columns are unioned across images', () => {
		// One filename matches the pattern, one does not; the columns must still
		// line up so the two exports concatenate.
		const rows = [
			{ roiId: '1', roiName: 'A', roiKind: 'mask', channel: 0, area: 10, fileName: 'a.tif' },
			{ roiId: '2', roiName: 'B', roiKind: 'mask', channel: 0, area: 20, fileName: 'b.tif' },
		];
		const text = roiIo.rowsToDelimitedText(rows, {
			unit: 'px', pixelWidth: 1, pixelHeight: 1, calibrationOrigin: 'none',
		}, {
			extraColumnsForRow: row => (row.fileName === 'a.tif' ? { condition: 'control' } : {}),
		});
		const lines = text.trim().split('\n');
		const columnCount = lines[0].split(',').length;
		for (const line of lines) {
			assert.strictEqual(line.split(',').length, columnCount, `ragged row: ${line}`);
		}
		assert.ok(lines[0].startsWith('condition'), 'the grouping column is missing from the header');
	});

	await test('filename patterns become grouping columns', () => {
		const matched = roiIo.matchFilenamePattern('control_rep2_005.tif', '{condition}_{replicate}_{index}.tif');
		assert.deepStrictEqual(matched, { condition: 'control', replicate: 'rep2', index: '005' });
		assert.strictEqual(roiIo.matchFilenamePattern('other.tif', '{a}_{b}.tif'), null);
	});

	await test('group summaries report n, mean and SEM', () => {
		const rows = [
			{ roiId: '1', roiName: 'A', roiKind: 'rect', channel: 0, area: 10, group: 'x' },
			{ roiId: '2', roiName: 'B', roiKind: 'rect', channel: 0, area: 20, group: 'x' },
			{ roiId: '3', roiName: 'C', roiKind: 'rect', channel: 0, area: 30, group: 'x' },
		];
		const [summary] = roiIo.summarizeByGroup(rows, 'area', row => row.group);
		assert.strictEqual(summary.n, 3);
		close(summary.mean, 20, 1e-9, 'group mean');
		close(summary.stdDev, 10, 1e-9, 'group stddev');
		close(summary.sem, 10 / Math.sqrt(3), 1e-9, 'group SEM');
	});

	await test('the pandas script reflects the actual session, not a fixed template', () => {
		const script = roiIo.buildPandasScript({
			csvName: 'sample-results.csv',
			columns: ['area', 'channel', 'mean', 'roiName'],
			unit: 'µm',
			pixelWidth: 0.325,
			pixelHeight: 0.325,
			calibrationOrigin: 'ome',
			groupColumns: ['condition', 'replicate'],
			derivedColumns: [{ name: 'density', expression: 'mean / area ^ 2' }],
			thresholdMethod: 'otsu',
			roiCount: 42,
			channelCount: 3,
		});

		assert.ok(script.includes('sample-results.csv'), 'the CSV name is missing');
		assert.ok(script.includes('0.325') && script.includes('µm'), 'the calibration is missing');
		assert.ok(script.includes('otsu'), 'the threshold provenance is missing');
		assert.ok(script.includes('42 ROI'), 'the ROI count is missing');
		assert.ok(script.includes('"condition", "replicate"'), 'the grouping columns are missing');
		assert.ok(script.includes('area, channel, mean, roiName'), 'the column list is missing');
		// ^ is exponentiation in our expressions and XOR in pandas; translating it
		// is the difference between a right answer and a silently wrong one.
		assert.ok(script.includes('df["density"] = np.divide(col("mean"), js_pow(col("area"), 2.0))'),
			'the derived expression was not translated for pandas');
		assert.ok(script.includes('import numpy as np'), 'the derived column needs numpy');
		assert.ok(!/=.*area \^ 2/.test(script), 'a raw ^ survived into the pandas expression');
		assert.ok(script.includes('df["channel"] == 0'), 'multi-channel handling is missing');

		// A different session must produce a different script.
		const other = roiIo.buildPandasScript({
			csvName: 'other-results.csv',
			columns: ['length', 'channel', 'roiName'],
			unit: 'px',
			pixelWidth: 1,
			pixelHeight: 1,
			calibrationOrigin: 'none',
			groupColumns: [],
			derivedColumns: [],
			roiCount: 1,
			channelCount: 1,
		});
		assert.notStrictEqual(other, script);
		assert.ok(other.includes('Uncalibrated'), 'an uncalibrated session should say so');
		assert.ok(other.includes('"length"'), 'the summary column should follow the available measurements');
		assert.ok(!other.includes('df["channel"] == 0'), 'single-channel data needs no channel filter');
	});

	console.log('\n🧮 Expressions');

	await test('arithmetic, precedence and functions evaluate correctly', () => {
		const cases = [
			['1 + 2 * 3', {}, 7],
			['(1 + 2) * 3', {}, 9],
			['2 ^ 3 ^ 2', {}, 512],
			['-4 + 10', {}, 6],
			['sqrt(16)', {}, 4],
			['max(3, 7)', {}, 7],
			['rawIntegratedDensity / area', { rawIntegratedDensity: 500, area: 20 }, 25],
			['log10(1000)', {}, 3],
			['1e-2 * 100', {}, 1],
		];
		for (const [source, scope, expected] of cases) {
			const value = expression.compileExpression(source)(scope);
			close(value, expected, 1e-9, source);
		}
	});

	await test('a leading minus applies after ^, as in the exported pandas script', () => {
		// pandas evaluates the exported `-a ** 2` as -(a ** 2); the panel must agree.
		const cases = [
			['-2 ^ 2', {}, -4],
			['-x ^ 2', { x: 3 }, -9],
			['2 ^ -1', {}, 0.5],
			['2 ^ -2 ^ 2', {}, 1 / 16],
			['(-2) ^ 2', {}, 4],
			['3 * -2 ^ 2', {}, -12],
			['10 - -2 ^ 2', {}, 14],
		];
		for (const [source, scope, expected] of cases) {
			close(expression.compileExpression(source)(scope), expected, 1e-12, source);
		}
	});

	await test('names never resolve to Object.prototype members', () => {
		assert.ok(Number.isNaN(expression.compileExpression('constructor')({})), 'constructor evaluated to a non-number');
		assert.ok(Number.isNaN(expression.compileExpression('toString + 1')({})));
		assert.throws(() => expression.compileExpression('constructor(1)'), /Unknown function/);
		assert.throws(() => expression.compileExpression('__proto__(1)'), /Unknown function/);
		assert.deepStrictEqual(expression.expressionDependencies('constructor + area'), ['constructor', 'area']);
	});

	await test('the pandas translation keeps the panel\'s meaning where Python differs', () => {
		// Checked against pandas 3.1 / NumPy over 9000 random expressions: the
		// Python column equals compileExpression row by row.
		const py = source => expression.expressionToNumpy(source);
		assert.strictEqual(py('a % b'), 'np.fmod(col("a"), col("b"))', 'Python % is a floored modulo; -7 % 3 must stay -1');
		assert.strictEqual(py('round(a)'), 'np.floor(col("a") + 0.5)', 'Python rounds halves to even; Math.round rounds them up');
		assert.strictEqual(py('-a ^ 2'), '(-js_pow(col("a"), 2.0))');
		assert.strictEqual(py('1 / 0'), 'np.divide(1.0, 0.0)', 'a constant over zero must be Infinity, not ZeroDivisionError');
		assert.strictEqual(py('-0'), '(-0.0)', 'an integer literal would lose the sign of zero');
		assert.strictEqual(py('max(a, b, 2)'), 'np.maximum(np.maximum((col("a") + 0.0), col("b")), 2.0)');
		assert.strictEqual(py('min()'), 'np.inf');
		assert.strictEqual(py('atan2(a, pi) * e'), '(np.arctan2(col("a"), np.pi) * np.e)');
		assert.strictEqual(py('LOG2(a)'), 'np.log2(col("a"))');
		assert.throws(() => py('nope(a)'), /Unknown function/);
	});

	await test('a number with two decimal points is an error, not its prefix', () => {
		assert.throws(() => expression.compileExpression('1.2.3 * area'), /decimal point/);
	});

	await test('unknown identifiers become NaN rather than throwing', () => {
		assert.ok(Number.isNaN(expression.compileExpression('missingColumn * 2')({})));
	});

	await test('malformed expressions raise a positioned error', () => {
		assert.throws(() => expression.compileExpression('1 +'), /Unexpected end/);
		assert.throws(() => expression.compileExpression('nope(3)'), /Unknown function/);
		assert.throws(() => expression.compileExpression('1 $ 2'), /Unexpected character/);
	});

	console.log('\n📏 Calibration');

	await test('TIFF resolution tags become a pixel size', () => {
		const result = calibration.calibrationFromTiffTags({ t282: 300, t283: 300, t296: 2 });
		close(result.pixelWidth, 1 / 300, 1e-12, 'pixel width');
		assert.strictEqual(result.unit, 'inch');
		assert.strictEqual(result.origin, 'tiff-resolution');
	});

	await test('meaningless resolution tags are rejected, not reported as inches', () => {
		// ResolutionUnit 1 means "no absolute unit", and 1x1 is the placeholder
		// writers emit when they have nothing to say.
		assert.strictEqual(calibration.calibrationFromTiffTags({ t282: 300, t283: 300, t296: 1 }), null);
		assert.strictEqual(calibration.calibrationFromTiffTags({ t282: 1, t283: 1, t296: 2 }), null);
		assert.strictEqual(calibration.calibrationFromTiffTags({}), null);
	});

	await test('ImageJ TIFFs take their unit from the description', () => {
		const description = 'ImageJ=1.54f\nimages=3\nunit=\\u00B5m\nspacing=2.0\n';
		const result = calibration.calibrationFromTiffTags({ t282: 4, t283: 4, t296: 1, t270: description });
		assert.strictEqual(result.unit, '\u00B5m');
		close(result.pixelWidth, 0.25, 1e-12, 'ImageJ pixel width');
		assert.strictEqual(result.origin, 'tiff-resolution');
		assert.strictEqual(calibration.imageJUnit(description), '\u00B5m');
		assert.strictEqual(calibration.imageJUnit('ImageJ=1.54f\nunit=pixel\n'), null);
		assert.strictEqual(calibration.imageJUnit('unit=\\u00B5m'), null, 'only ImageJ descriptions are read');
		assert.strictEqual(calibration.calibrationFromTiffTags({ t282: 4, t283: 4, t296: 1, t270: 'ImageJ=1.54f\n' }), null);
		assert.strictEqual(calibration.calibrationFromTiffTags({ t282: 1, t283: 1, t296: 2 }), null, 'a 1x1 inch resolution says nothing');
		// ImageJ writes unit= only for a calibrated image: 1 pixel per µm is a scale.
		assert.strictEqual(calibration.calibrationFromTiffTags({ t282: 1, t283: 1, t296: 1, t270: description }).pixelWidth, 1);
		assert.strictEqual(calibration.calibrationFromTiffTags({ t282: 4, t283: 2, t296: 1, t270: `${description}yunit=nm\n` }), null,
			'a different vertical unit cannot share one unit field');
		assert.strictEqual(calibration.calibrationFromTiffTags({ t282: 4, t283: 2, t296: 1, t270: `${description}yunit=\\u00B5m\n` }).pixelHeight, 0.5);
		close(calibration.calibrationFromTiffTags({ t282: 4, t283: 4, t296: 3, t270: description }).pixelWidth, 0.25, 1e-12, 'cm still wins when declared');
		assert.strictEqual(calibration.calibrationFromTiffTags({ t282: 4, t283: 4, t296: 3, t270: description }).unit, 'cm');
		const fromList = calibration.calibrationFromTagList([
			{ tag: 282, name: 'XResolution', value: '4, 1' }, { tag: 283, name: 'YResolution', value: '4, 1' },
			{ tag: 296, name: 'ResolutionUnit', value: '1' }, { tag: 270, name: 'ImageDescription', value: description },
		]);
		assert.strictEqual(fromList.unit, '\u00B5m');
	});

	await test('rational resolution tags are read as the decoder prints them', () => {
		const description = 'ImageJ=1.53v\nimages=41\nchannels=41\nmode=color\nunit=\\u00B5m\nspacing=NaN\n';
		const tags = (x, unit = '1') => [
			{ tag: 282, name: 'XResolution', value: x }, { tag: 283, name: 'YResolution', value: x },
			{ tag: 296, name: 'ResolutionUnit', value: unit }, { tag: 270, name: 'ImageDescription', value: description },
		];
		const real = calibration.calibrationFromTagList(tags('1970051/1000000 (1.970051)'));
		close(real.pixelWidth, 1 / 1.970051, 1e-12, 'pixel width from "N/D (x)"');
		assert.strictEqual(real.unit, '\u00B5m');
		assert.strictEqual(calibration.chooseScaleBarLength(1856, real).label, '200 \u00B5m', 'a 1856 px wide image gets a sensible bar');
		assert.strictEqual(calibration.calibrationFromTagList(tags('1/3 (0.333333)')).pixelWidth, 3, 'the exact fraction wins over its rounded decimal');
		close(calibration.calibrationFromTagList(tags('4, 1')).pixelWidth, 0.25, 1e-12, 'the "num, den" form still works');
		close(calibration.calibrationFromTagList(tags('4')).pixelWidth, 0.25, 1e-12, 'a plain number still works');
		close(calibration.calibrationFromTagList(tags('1970051/1000000 (1.970051), 5/1 (5.000000)')).pixelWidth, 1 / 1.970051, 1e-12, 'the first of several values');
		assert.strictEqual(calibration.calibrationFromTagList(tags('5/0')), null, 'a zero denominator is not a scale');
	});

	await test('OME physical sizes win over resolution tags', () => {
		const result = calibration.autoCalibration(
			{ physicalSizeX: 0.325, physicalSizeY: 0.325, physicalSizeXUnit: 'µm' },
			{ t282: 300, t283: 300, t296: 2 },
		);
		assert.strictEqual(result.origin, 'ome');
		close(result.pixelWidth, 0.325, 1e-12, 'OME pixel width');
	});

	await test('mixed OME units are refused rather than silently mismatched', () => {
		const result = calibration.calibrationFromOme({
			physicalSizeX: 1, physicalSizeY: 1, physicalSizeXUnit: 'µm', physicalSizeYUnit: 'nm',
		});
		assert.strictEqual(result, null);
		const zInNm = calibration.calibrationFromOme({
			physicalSizeX: 0.1, physicalSizeY: 0.1, physicalSizeZ: 300, physicalSizeXUnit: 'µm', physicalSizeZUnit: 'nm',
		});
		assert.strictEqual(zInNm.pixelDepth, undefined, 'a 300 nm step was reported as 300 µm');
		assert.strictEqual(calibration.calibrationFromOme({
			physicalSizeX: 0.1, physicalSizeY: 0.1, physicalSizeZ: 0.3, physicalSizeXUnit: 'µm',
		}).pixelDepth, 0.3);
	});

	await test('a known distance sets the scale', () => {
		const result = calibration.calibrationFromKnownDistance(200, 50, 'µm');
		close(result.pixelWidth, 0.25, 1e-12, 'pixel width from a known distance');
		assert.strictEqual(result.origin, 'manual');
	});

	await test('DICOM Pixel Spacing is read as row-then-column', () => {
		// Anisotropic on purpose: square spacing would hide a swapped pair.
		const result = calibration.calibrationFromDicom({
			pixelSpacing: '0.5\\0.75',
			sliceThickness: '3.0',
		});
		close(result.pixelHeight, 0.5, 1e-12, 'spacing between rows is the pixel height');
		close(result.pixelWidth, 0.75, 1e-12, 'spacing between columns is the pixel width');
		close(result.pixelDepth, 3.0, 1e-12, 'slice thickness is the pixel depth');
		assert.strictEqual(result.unit, 'mm');
		assert.strictEqual(result.origin, 'dicom');
	});

	await test('Spacing Between Slices wins over Slice Thickness for depth', () => {
		const result = calibration.calibrationFromDicom({
			pixelSpacing: '1\\1', sliceThickness: '5', spacingBetweenSlices: '2.5',
		});
		close(result.pixelDepth, 2.5, 1e-12, 'reconstructed slice spacing');
	});

	await test('Imager Pixel Spacing is used only when patient spacing is absent', () => {
		const detector = calibration.calibrationFromDicom({ imagerPixelSpacing: '0.2\\0.2' });
		assert.strictEqual(detector.origin, 'dicom-detector');
		close(detector.pixelWidth, 0.2, 1e-12, 'detector-plane pixel width');

		const patient = calibration.calibrationFromDicom({
			pixelSpacing: '0.4\\0.4', imagerPixelSpacing: '0.2\\0.2',
		});
		assert.strictEqual(patient.origin, 'dicom');
		close(patient.pixelWidth, 0.4, 1e-12, 'patient-plane pixel width');
	});

	await test('a scanned film is calibrated by the spacing of the scanner', () => {
		const film = calibration.calibrationFromDicom({ nominalScannedPixelSpacing: '0.1\\0.2' });
		assert.strictEqual(film.origin, 'dicom-scanned');
		close(film.pixelHeight, 0.1, 1e-12, 'row spacing of the scan');
		close(film.pixelWidth, 0.2, 1e-12, 'column spacing of the scan');
	});

	await test('missing or malformed DICOM spacing leaves the image uncalibrated', () => {
		assert.strictEqual(calibration.calibrationFromDicom({}), null);
		assert.strictEqual(calibration.calibrationFromDicom(null), null);
		// A single value, a zero, or a non-number is not a usable pair.
		assert.strictEqual(calibration.calibrationFromDicom({ pixelSpacing: '0.5' }), null);
		assert.strictEqual(calibration.calibrationFromDicom({ pixelSpacing: '0\\0' }), null);
		assert.strictEqual(calibration.calibrationFromDicom({ pixelSpacing: 'n/a\\n/a' }), null);
	});

	await test('numbers keep the zeros that are part of their value', () => {
		for (const [value, text] of [[1000, '1000'], [2000, '2000'], [10000, '10000'], [500000, '500000'], [100, '100'], [10, '10'], [0.5, '0.5'], [0.25, '0.25'], [1.5, '1.5'], [0, '0'], [-2000, '-2000'], [12.3456, '12.35']]) {
			assert.strictEqual(calibration.formatNumber(value), text, `formatNumber(${value})`);
		}
		assert.strictEqual(calibration.formatNumber(2000, 6), '2000');
		assert.strictEqual(calibration.formatNumber(100000, 6), '100000');
	});

	await test('a zoomed-out scale bar keeps its magnitude (ImageJ 1.97 pixels per micron)', () => {
		const cal = calibration.calibrationFromTiffTags({ t282: 1.97, t283: 1.97, t296: 1, t270: 'ImageJ=1.54f\nunit=um\n' });
		assert.ok(Math.abs(cal.pixelWidth - 1 / 1.97) < 1e-12);
		const labels = [[1000, '100 um'], [5000, '500 um'], [10000, '1000 um'], [20000, '2000 um'], [100000, '10000 um']];
		for (const [visible, label] of labels) {
			assert.strictEqual(calibration.chooseScaleBarLength(visible, cal).label, label, `${visible} px visible`);
		}
	});

	await test('the scale bar picks a round number', () => {
		const bar = calibration.chooseScaleBarLength(
			1000, { pixelWidth: 0.5, pixelHeight: 0.5, unit: 'µm', origin: 'manual' }, 0.2);
		assert.ok(/^(1|2|5)0*(\.\d+)? µm$/.test(bar.label), `scale bar label "${bar.label}" is not a round number`);
	});


	await test('median and mode match a full sort exactly, signed zeros included', () => {
		// The reference is the sort-based implementation medianAndMode replaced.
		const reference = (input, n) => {
			let min = Infinity, max = -Infinity;
			for (let i = 0; i < n; i++) { if (input[i] < min) min = input[i]; if (input[i] > max) max = input[i]; }
			const sorted = input.slice(0, n).sort();
			const median = n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
			let mode;
			if (max === min) mode = min;
			else {
				let best = sorted[0], bestRun = 0, run = 0, integral = true;
				for (let i = 0; i < n; i++) {
					if (!Number.isInteger(sorted[i])) { integral = false; break; }
					run = i > 0 && sorted[i] === sorted[i - 1] ? run + 1 : 1;
					if (run > bestRun) { bestRun = run; best = sorted[i]; }
				}
				if (integral) mode = best;
				else {
					const counts = new Int32Array(256), scale = 256 / (max - min);
					for (let i = 0; i < n; i++) counts[Math.min(255, Math.max(0, Math.floor((sorted[i] - min) * scale)))]++;
					let bestBin = 0;
					for (let i = 1; i < 256; i++) if (counts[i] > counts[bestBin]) bestBin = i;
					mode = min + (bestBin + 0.5) / scale;
				}
			}
			return { median, mode, min, max };
		};
		let seed = 7;
		const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
		const generators = [
			() => Math.floor(random() * 65536),
			() => Math.floor(random() * 7) - 3,
			() => [0, -0, 1, -1][Math.floor(random() * 4)],
			() => [0, -0][Math.floor(random() * 2)],
			() => (random() < 0.5 ? -0 : 0) + (random() < 0.3 ? 2 : 0),
			() => Math.floor(random() * 4e9) - 2e9,
			() => (random() - 0.5) * 1e3,
			() => [-0, 0, 0.5, -0.25][Math.floor(random() * 4)],
			() => Math.round(random() * 10) / 4,
			() => 42,
		];
		let cases = 0;
		for (const generate of generators) {
			for (const n of [1, 2, 3, 4, 5, 31, 32, 33, 100, 1001, 4096, 50000]) {
				const input = Float64Array.from({ length: n }, generate);
				const expected = reference(input, n);
				const actual = statistics.medianAndMode(input.slice(), n, expected.min, expected.max);
				assert.ok(Object.is(actual.median, expected.median), `median of n=${n} from ${generate}: ${actual.median} != ${expected.median}`);
				assert.ok(Object.is(actual.mode, expected.mode), `mode of n=${n} from ${generate}: ${actual.mode} != ${expected.mode}`);
				cases++;
			}
		}
		// Sorted and reverse-sorted input must not degrade selection into quadratic time.
		const ramp = Float64Array.from({ length: 200001 }, (_, i) => i + 0.5);
		for (const input of [ramp, ramp.slice().reverse()]) {
			const started = performance.now();
			const actual = statistics.medianAndMode(input.slice(), input.length, 0.5, 200000.5);
			assert.strictEqual(actual.median, 100000.5);
			assert.ok(performance.now() - started < 1000, 'selection stays linear on ordered input');
		}
		assert.ok(cases === generators.length * 12);
	});


	await test('shared ROI geometry across channels gives the same rows as measuring each alone', () => {
		const width = 40, height = 30, channels = 3;
		const data = new Float32Array(width * height * channels);
		for (let i = 0; i < data.length; i++) data[i] = ((i * 2654435761) >>> 20) / 7 - 100;
		data[5] = NaN; data[17] = -0;
		const source = { width, height, channels, data, isFloat: true, typeMax: 1, page: 0, fileName: 'f' };
		const mask = new Uint8Array(12 * 8); for (let i = 0; i < mask.length; i += 3) mask[i] = 1;
		const rois = [
			{ id: 'r', kind: 'rect', name: 'r', x: 2, y: 3, width: 20, height: 10 },
			{ id: 'e', kind: 'ellipse', name: 'e', x: 5, y: 4, width: 25, height: 18, angle: 0.4 },
			{ id: 'p', kind: 'polygon', name: 'p', points: [1, 1, 30, 4, 22, 25, 3, 20] },
			{ id: 'm', kind: 'mask', name: 'm', x: 10, y: 10, width: 12, height: 8, mask },
			{ id: 'z', kind: 'rect', name: 'z', x: 39, y: 29, width: 0, height: 0 },
			{ id: 'l', kind: 'line', name: 'l', points: [0, 0, 30, 20] },
			{ id: 't', kind: 'point', name: 't', points: [3, 4, 10, 11] },
		];
		const calibration = { pixelWidth: 0.5, pixelHeight: 2, unit: 'um', origin: 'none' };
		const together = statistics.measureAll(rois, source, calibration, [0, 1, 2]);
		const alone = rois.flatMap(roi => [0, 1, 2].map(channel => statistics.measureRoi(roi, source, calibration, channel)));
		const spell = rows => JSON.stringify(rows, (key, value) => typeof value === 'number' && (Object.is(value, -0) || !Number.isFinite(value)) ? `#${Object.is(value, -0) ? '-0' : value}` : value);
		assert.strictEqual(spell(together), spell(alone));
		assert.ok(together.some(row => row.roiId === 'e' && row.channel === 2 && Number.isFinite(row.major)));
	});


	await test('mask contours are traced once per mask array and box', async () => {
		const { maskContour } = await import(moduleUrl('geometry.js'));
		const mask = new Uint8Array(6 * 5); for (const i of [7, 8, 9, 13, 14, 15, 20]) mask[i] = 1;
		const roi = { x: 3, y: 4, width: 6, height: 5, mask };
		const first = maskContour(roi);
		assert.ok(first.length >= 8 && Object.isFrozen(first));
		assert.strictEqual(maskContour({ ...roi }), first, 'same mask and box reuse the trace');
		const moved = maskContour({ ...roi, x: 4 });
		assert.notStrictEqual(moved, first);
		assert.deepStrictEqual(moved.filter((_, i) => i % 2 === 0), first.filter((_, i) => i % 2 === 0).map(x => x + 1));
		const copy = maskContour({ ...roi, mask: mask.slice() });
		assert.notStrictEqual(copy, moved);
		assert.deepStrictEqual([...copy], [...first], 'a new array traces to the same outline');
	});

	await test('slide scanners and microscopes give their own pixel size', () => {
		const from = (description, more = []) => {
			const found = calibration.calibrationFromTagList([{ tag: 270, name: 'ImageDescription', value: description }, { tag: 282, name: 'XResolution', value: '72' },
				{ tag: 283, name: 'YResolution', value: '72' }, ...more]);
			return found && [found.pixelWidth, found.pixelHeight, found.pixelDepth, found.unit, found.format].map(value => typeof value === 'number' ? Number(value.toPrecision(6)) : value);
		};
		assert.deepStrictEqual(from('Aperio Image Library v11.2.1\r\n46000x32914 [0,100 46000x32914] (256x256) JPEG/RGB Q=70|AppMag = 40|MPP = 0.2508|Left = 25.7'),
			[0.2508, 0.2508, undefined, 'µm', 'Aperio']);
		assert.deepStrictEqual(from('<MetaData>\r\n<prop id="Description" type="string" value=""/>\r\n<PlaneInfo>\r\n<prop id="spatial-calibration-state" type="bool" value="on"/>'
			+ '<prop id="spatial-calibration-x" type="float" value="0.16125"/><prop id="spatial-calibration-y" type="float" value="0.16125"/><prop id="spatial-calibration-units" type="string" value="um"/></PlaneInfo></MetaData>'),
			[0.16125, 0.16125, undefined, 'µm', 'MetaMorph']);
		const scn = '<scn xmlns="http://www.leica-microsystems.com/scn/2010/10/01"><collection><image name="macro"><pixels sizeX="1616" sizeY="4668"><dimension sizeX="1616" sizeY="4668" ifd="0"/></pixels>'
			+ '<view sizeX="26564529" sizeY="76734720"/></image><image name="scan"><pixels sizeX="40000" sizeY="20000"><dimension sizeX="40000" sizeY="20000" r="0" ifd="3"/><dimension sizeX="10000" sizeY="5000" r="1" ifd="4"/></pixels>'
			+ '<view sizeX="10000000" sizeY="5000000" offsetX="5"/></image></collection></scn>';
		assert.deepStrictEqual(from(scn, [{ tag: 256, name: 'ImageWidth', value: '10000' }]), [0.25, 0.25, undefined, 'µm', 'Leica SCN']);
		assert.deepStrictEqual(from('<?xml version="1.0" encoding="UTF-8" ?><DataObject ObjectType="DPUfsImport"><Attribute Name="DICOM_PIXEL_SPACING" Group="0x0028" Element="0x0030" PMSVR="IDoubleArray">'
			+ '"0.000227273" "0.000226891"</Attribute></DataObject>'), [0.226891, 0.227273, undefined, 'µm', 'Philips']);
		assert.deepStrictEqual(from('', [{ tag: 34412, name: 'ZeissLSM', value: 'DimensionX = 512, DimensionY = 512, DimensionZ = 9, DimensionChannels = 2, DimensionTime = 1, VoxelSizeX = 1.2e-7 m, VoxelSizeY = 1.2e-7 m, VoxelSizeZ = 5e-7 m' }]),
			[0.12, 0.12, 0.5, 'µm', 'Zeiss LSM']);
		assert.strictEqual(from('scanned at 72 dpi')[3], 'inch');
	});

	await test('an image held as a smaller level is measured in its own pixels', async () => {
		const { MeasurementResults } = await import(moduleUrl('results.js'));
		const { scaleRoi } = await import(moduleUrl('reduced.js'));
		const width = 240, height = 160, reduction = 8;
		const value = (x, y) => x + 3 * y;
		const image = { width, height, channels: 1, data: Float32Array.from({ length: width * height }, (_, i) => value(i % width, Math.floor(i / width))), isFloat: true, typeMax: 1 };
		const level = { width: width / reduction, height: height / reduction, channels: 1, isFloat: true, typeMax: 1,
			data: Float32Array.from({ length: width * height / reduction ** 2 }, (_, i) => value((i % 30) * reduction + 3.5, Math.floor(i / 30) * reduction + 3.5)) };
		const reads = [];
		const source = { ...level, fullSize: { width, height }, readFull: async rect => {
			reads.push(rect);
			const data = new Float32Array(rect.width * rect.height);
			for (let y = 0; y < rect.height; y++) { for (let x = 0; x < rect.width; x++) { data[y * rect.width + x] = value(rect.x + x, rect.y + y); } }
			return { width: rect.width, height: rect.height, channels: 1, data };
		} };
		const mask = new Uint8Array(40 * 30).fill(1); mask[0] = 0;
		const rois = [
			{ id: 'rect', kind: 'rect', name: 'r', x: 40, y: 24, width: 80, height: 56 },
			{ id: 'turned', kind: 'rect', name: 't', x: 60, y: 40, width: 64, height: 32, angle: 0.4 },
			{ id: 'ellipse', kind: 'ellipse', name: 'e', x: 100.5, y: 40, width: 70, height: 50 },
			{ id: 'polygon', kind: 'polygon', name: 'p', points: [20, 20, 120, 30, 90, 120, 30, 100] },
			{ id: 'mask', kind: 'mask', name: 'm', x: 50, y: 60, width: 40, height: 30, mask },
			{ id: 'line', kind: 'line', name: 'l', points: [10, 10, 210, 110], lineWidth: 3 },
			{ id: 'point', kind: 'point', name: 'q', points: [17, 33, 100, 90] },
			{ id: 'tiny', kind: 'rect', name: 'u', x: 101, y: 51, width: 2, height: 2 },
			{ id: 'edge', kind: 'rect', name: 'v', x: -10, y: 130, width: 40, height: 60 },
		];
		const calibration = { pixelWidth: 0.5, pixelHeight: 0.5, unit: 'um', origin: 'ome' };
		const expected = Object.fromEntries(statistics.measureAll(rois, image, calibration, [0]).map(row => [row.roiId, row]));
		const geometry = ['pixelCount', 'area', 'perimeter', 'length', 'bx', 'by', 'width', 'height', 'major', 'minor', 'feret', 'centroidX', 'centroidY'];
		for (const roi of rois) {
			const row = statistics.measureRoi(roi, source, calibration, 0);
			assert.strictEqual(row.intensityReduction, reduction, roi.id);
			for (const key of geometry) {
				assert.strictEqual(row[key] === undefined, expected[roi.id][key] === undefined, `${roi.id} ${key}`);
				if (row[key] !== undefined) { close(row[key], expected[roi.id][key], 0.02, `${roi.id} ${key}`); }
			}
			assert.ok(Math.abs(row.mean - expected[roi.id].mean) < 3 * reduction, `${roi.id} mean ${row.mean} ${expected[roi.id].mean}`);
		}
		const profile = statistics.sampleLineProfile(source, rois[5], 0);
		close(profile.distance.at(-1), Math.hypot(200, 100), 0.05, 'profile length');
		assert.strictEqual(scaleRoi({ kind: 'point', points: [17, 33] }, 1 / 8, 1 / 8).points.join(), '2,4');

		// Read from the file, every number is the one of the whole image.
		const results = new MeasurementResults({ getSource: () => source, getCalibration: () => calibration, getRois: () => rois,
			provenance: () => ({}), extraColumns: () => ({}), changed() {} });
		results.measure();
		await results.measureExactly();
		for (const row of results.getRows()) {
			for (const [key, wanted] of Object.entries(expected[row.roiId])) {
				if (typeof wanted !== 'number' || Number.isNaN(wanted)) { assert.deepStrictEqual(row[key], wanted, `${row.roiId} ${key}`); continue; }
				assert.ok(Math.abs(row[key] - wanted) <= 1e-6 * Math.max(1, Math.abs(wanted)), `${row.roiId} ${key}: ${row[key]} instead of ${wanted}`);
			}
			assert.strictEqual(row.intensityReduction, undefined);
		}
		const count = reads.length;
		results.measure();
		await results.measureExactly();
		assert.strictEqual(reads.length, count, 'measured regions are not read again');
	});

	console.log('\n' + '─'.repeat(60));
	if (failed === 0) {
		console.log(`🎉 All ${passed} measurement tests passed.`);
	} else {
		console.log(`❌ ${failed} of ${passed + failed} measurement tests failed.`);
		process.exitCode = 1;
	}
}

main().catch(error => {
	console.error('Test harness failed:', error);
	process.exitCode = 1;
});
