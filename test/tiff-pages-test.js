/**
 * Tests for the pyramid-level policy (media/modules/tiff-pages.ts).
 *
 * The classification itself is Rust's job and is tested there; what lives here
 * is the DISPLAY policy built on top of it, which is where the judgement calls
 * are:
 *
 *   - a pyramid's extra IFDs are levels of one image, not pages;
 *   - full resolution is the default while it is displayable and cheap enough
 *     that nobody waits for it, because a reduced level means an approximate
 *     readout; past that, the window decides and the viewer says so;
 *   - a level is never chosen below the size it will be displayed at, since
 *     that would show interpolated pixels the file does not contain.
 *
 * Run with: node test/tiff-pages-test.js
 */

const assert = require('assert');
const path = require('path');

/** The directory JSON a 4-level COG produces, as the decoder emits it. */
function cogDirectory() {
	return JSON.stringify([
		{ index: 0, width: 8000, height: 8000, samplesPerPixel: 1, subfileType: 0, kind: 'image', parent: null, reduction: 1, subIfdCount: 0 },
		{ index: 1, width: 4000, height: 4000, samplesPerPixel: 1, subfileType: 1, kind: 'overview', parent: 0, reduction: 2, subIfdCount: 0 },
		{ index: 2, width: 2000, height: 2000, samplesPerPixel: 1, subfileType: 1, kind: 'overview', parent: 0, reduction: 4, subIfdCount: 0 },
		{ index: 3, width: 1000, height: 1000, samplesPerPixel: 1, subfileType: 1, kind: 'overview', parent: 0, reduction: 8, subIfdCount: 0 },
	]);
}

async function main() {
	console.log('🧪 Running TIFF pyramid-level policy tests...\n');

	const pages = await import(
		path.join('..', 'out', 'media', 'modules', 'tiff-pages.js').replace(/\\/g, '/')
	);
	const {
		parsePageDirectory, imagePages, levelsForPage, pageOwningIfd,
		isPyramidal, levelForDisplayWidth, chooseOpenLevel, chooseRemoteOpenLevel, levelLabel, spreadBlocks,
	} = pages;

	// Generated detail levels are display-only and preserve strip boundaries.
	{
		const full = { index: 0, width: 20480, height: 20480, samplesPerPixel: 1,
			kind: 'image', parent: null, reduction: 1, blockWidth: 20480, blockHeight: 64 };
		const base = { ...full, index: 1, kind: 'overview', parent: 0, generated: true,
			reduction: 8, width: 2560, height: 2560 };
		const native = [full, base];
		const detail = pages.scenePageDirectory(native);
		const backed = pages.scenePageDirectory(native, true);
		assert.equal(detail[0].blockWidth, 2048);
		assert.equal(backed[0].blockWidth, 1024);
		assert.ok(backed.filter(level => level.sourceIndex !== undefined).every(level => level.blockWidth === 1024));
		assert.equal(full.blockWidth, full.width);
		assert.equal(native.length, 2, 'never add synthetic IFDs to the decoder directory');
		for (const [zoom, reduction] of [[0.1, 8], [0.2, 4], [0.4, 2], [1, 1]]) {
			const level = levelForDisplayWidth(detail, 0, full.width * zoom);
			assert.equal(level.reduction, reduction);
			if (reduction === 2 || reduction === 4) {
				assert.equal(level.sourceIndex, 0);
				assert.equal(level.blockHeight * reduction, full.blockHeight);
			}
		}
		const fax = { ...base, lineArt: true };
		// 3840 × 2160 at 26% zoom into a 1/4 overview. Even the bare
		// 1/2 view spans nearly the full 32 MP before snapping to tiles.
		const scan = { ...full, width: 19866, height: 28087, blockWidth: 512, blockHeight: 512 };
		const overview = { ...fax, width: 4967, height: 7022, reduction: 4 };
		const levels = pages.scenePageDirectory([scan, overview]);
		const fallback = levels.find(level => level.cacheFallback);
		assert.equal(fallback.reduction, 3);
		assert.equal(fallback.blockWidth * 3 % scan.blockWidth, 0);
		assert.equal(fallback.blockHeight * 3 % scan.blockHeight, 0);
		assert.equal(levelForDisplayWidth(levels, 0, scan.width * 0.26).reduction, 2,
			'never select the fallback ahead of normal detail when there is space');
		assert.equal(levelForDisplayWidth(levels, 0, scan.width * 0.25).reduction, 4);
		assert.ok(!detail.some(level => level.cacheFallback), 'only fax runs support this reduction');
		for (const tile of [64, 256, 512, 2048]) {
			const stored = { ...full, blockWidth: tile, blockHeight: tile };
			const grouped = pages.scenePageDirectory([stored, fax]);
			for (const reduction of [1, 2, 4]) {
				const level = grouped.find(entry => entry.reduction === reduction);
				assert.ok(level);
				const width = level.blockWidth * reduction;
				const height = level.blockHeight * reduction;
				assert.equal(width % tile, 0);
				assert.equal(height % tile, 0);
				assert.ok(width * height <= Math.max(tile * tile, 1_048_576));
				assert.ok(width >= 512 && height >= 512, 'avoid one canvas per tiny tile');
			}
			assert.equal(stored.blockWidth, tile, 'preserve the decoder block geometry');
		}
		assert.deepEqual(pages.scenePageDirectory([full]), [full]);
		for (const rows of [1, 3, 7, 31, 33, 63]) {
			const stored = { ...full, blockHeight: rows };
			const grouped = pages.scenePageDirectory([stored, base]);
			for (const reduction of [1, 2, 4]) {
				const level = grouped.find(entry => entry.reduction === reduction);
				assert.ok(level);
				const sourceRows = level.blockHeight * reduction;
				assert.equal(sourceRows % rows, 0, 'read whole strips');
				assert.ok(sourceRows * full.width <= 8_000_000, 'bounded worker memory');
				if (rows === 1) assert.ok(sourceRows >= 32, 'avoid one request per row');
			}
			assert.equal(stored.blockHeight, rows);
		}
	}

	// 1. Parsing tolerates absence and rubbish rather than throwing into a load.
	{
		assert.deepStrictEqual(parsePageDirectory(''), []);
		assert.deepStrictEqual(parsePageDirectory(undefined), []);
		assert.deepStrictEqual(parsePageDirectory('not json'), []);
		assert.deepStrictEqual(parsePageDirectory('{"not":"an array"}'), []);
		console.log('✅ A missing or malformed directory yields no levels, not an error');
	}

	// 2. A pyramid is one page with levels, not four pages.
	{
		const directory = parsePageDirectory(cogDirectory());
		assert.strictEqual(directory.length, 4);
		assert.ok(isPyramidal(directory));
		assert.strictEqual(imagePages(directory).length, 1, 'a COG holds ONE image');
		assert.strictEqual(levelsForPage(directory, 0).length, 4);
		assert.strictEqual(pageOwningIfd(directory, 3), 0, 'an overview belongs to its page');
		console.log('✅ A 4-IFD COG reads as one page with four levels');
	}

	// 3. Levels come back full-resolution first, so index 0 is always the truth.
	{
		const levels = levelsForPage(parsePageDirectory(cogDirectory()), 0);
		assert.deepStrictEqual(levels.map(level => level.width), [8000, 4000, 2000, 1000]);
		assert.strictEqual(levelLabel(levels[0]), 'Full · 8000x8000');
		assert.strictEqual(levelLabel(levels[2]), '1/4 · 2000x2000');
		console.log('✅ Levels are ordered largest-first and labelled by their reduction');
	}

	// 4. Never choose a level below the display size: that would invent detail.
	{
		const directory = parsePageDirectory(cogDirectory());
		assert.strictEqual(levelForDisplayWidth(directory, 0, 900).width, 1000,
			'a 900px display uses the 1000px level, not the 2000px one');
		assert.strictEqual(levelForDisplayWidth(directory, 0, 1001).width, 2000,
			'one pixel over a level forces the next one up');
		assert.strictEqual(levelForDisplayWidth(directory, 0, 100000).width, 8000,
			'beyond full resolution there is nothing finer to ask for');
		console.log('✅ Level choice never goes below the displayed size');
	}

	// 5. A file with no overviews is the one-level case, not a special case.
	{
		const flat = parsePageDirectory(JSON.stringify([
			{ index: 0, width: 512, height: 512, samplesPerPixel: 1, subfileType: 0, kind: 'image', parent: null, reduction: 1, subIfdCount: 0 },
		]));
		assert.ok(!isPyramidal(flat));
		assert.strictEqual(levelsForPage(flat, 0).length, 1);
		assert.strictEqual(levelForDisplayWidth(flat, 0, 4000).width, 512);
		console.log('✅ A file without overviews behaves as a single level');
	}

	// 6. Opening policy: full resolution when it is displayable AND cheap
	//    enough that nobody waits for it, since a reduced level means an
	//    approximate readout. Past the budget, the window decides.
	{
		const directory = parsePageDirectory(cogDirectory());   // 8000x8000 = 64 MP
		const always = () => true;
		const generousBudget = 100_000_000;
		assert.strictEqual(chooseOpenLevel(directory, 0, 800, always, 1, generousBudget).index, 0,
			'within budget, full resolution is preferred over a faster level');

		// The default budget is below this file's 64 megapixels, so an
		// 800-pixel-wide window gets the level that matches it.
		assert.strictEqual(chooseOpenLevel(directory, 0, 800, always).width, 1000,
			'past the budget, the level is matched to the window');
		assert.strictEqual(chooseOpenLevel(directory, 0, 3000, always).width, 4000,
			'a bigger window still gets enough pixels to fill it');
		assert.strictEqual(chooseRemoteOpenLevel(directory, 0, 3000, always).width, 1000,
			'a large remote COG establishes a complete cheap overview before streaming detail');
		assert.strictEqual(chooseRemoteOpenLevel(directory, 0, 3000, always, generousBudget).width, 1000,
			'a large remote scene still starts cheaply even if its decode budget is generous');
		const ordinaryRemote = parsePageDirectory(JSON.stringify([
			{ index: 0, width: 7000, height: 7000, kind: 'image', parent: null, reduction: 1 },
			{ index: 1, width: 3500, height: 3500, kind: 'overview', parent: 0, reduction: 2 },
			{ index: 2, width: 1750, height: 1750, kind: 'overview', parent: 0, reduction: 4 },
		]));
		assert.strictEqual(chooseRemoteOpenLevel(ordinaryRemote, 0, 3000, always).width, 3500,
			'a remote TIFF below 50 MP keeps the existing window-matched open policy');
		console.log('✅ Opening prefers full resolution within budget, and the window past it');
	}

	// 6b. A file below the budget never opens approximate, however small the
	//     window — the wait it would save is not worth an approximate readout.
	{
		const small = parsePageDirectory(JSON.stringify([
			{ index: 0, width: 2000, height: 2000, kind: 'image', parent: null, reduction: 1, samplesPerPixel: 1, subfileType: 0, subIfdCount: 0 },
			{ index: 1, width: 1000, height: 1000, kind: 'overview', parent: 0, reduction: 2, samplesPerPixel: 1, subfileType: 1, subIfdCount: 0 },
		]));
		assert.strictEqual(chooseOpenLevel(small, 0, 200, () => true).index, 0);
		console.log('✅ A small pyramid always opens at full resolution');
	}

	// 7. …and falls back to a screen-sized level when it cannot.
	//    This is the 40000x40000 case: 1.6 gigapixels can never reach a canvas,
	//    and before this the file simply failed to open.
	{
		const huge = parsePageDirectory(JSON.stringify([
			{ index: 0, width: 40000, height: 40000, kind: 'image', parent: null, reduction: 1, samplesPerPixel: 1, subfileType: 0, subIfdCount: 0 },
			{ index: 1, width: 20000, height: 20000, kind: 'overview', parent: 0, reduction: 2, samplesPerPixel: 1, subfileType: 1, subIfdCount: 0 },
			{ index: 2, width: 10000, height: 10000, kind: 'overview', parent: 0, reduction: 4, samplesPerPixel: 1, subfileType: 1, subIfdCount: 0 },
			{ index: 3, width: 2500, height: 2500, kind: 'overview', parent: 0, reduction: 16, samplesPerPixel: 1, subfileType: 1, subIfdCount: 0 },
		]));
		// A canvas ceiling like Chromium's: bounded by total pixels.
		const canDisplay = (width, height) => width * height <= 268435456;
		const chosen = chooseOpenLevel(huge, 0, 1280, canDisplay);
		assert.strictEqual(chosen.width, 2500,
			'an undisplayable image opens at a level sized for the window');
		// Even with an unlimited budget, "cannot be drawn" still decides.
		assert.strictEqual(chooseOpenLevel(huge, 0, 1280, canDisplay, 1, Infinity).width, 2500);

		// Nothing displayable at all is reported, not guessed at.
		assert.strictEqual(chooseOpenLevel(huge, 0, 1280, () => false), null);
		console.log('✅ An image too large to display opens at its largest usable level');
	}

	// 8. A level that is displayable but smaller than the window still wins
	//    over an undisplayable full resolution — the walk starts at the
	//    window-sized level and descends only as far as it must.
	{
		const directory = parsePageDirectory(cogDirectory());
		const canDisplay = width => width <= 2000;
		assert.strictEqual(chooseOpenLevel(directory, 0, 3000, canDisplay).width, 2000);
		console.log('✅ The fallback walk stops at the largest displayable level');
	}

	{
		const clock = global.performance;
		const frames = new Map(), timers = new Map();
		let now = 0, id = 0, commits = 0;
		global.performance = { now: () => now };
		global.window = {
			requestAnimationFrame: fn => frames.set(++id, fn) && id,
			cancelAnimationFrame: key => frames.delete(key),
			setTimeout: fn => timers.set(++id, fn) && id,
			clearTimeout: key => timers.delete(key),
		};
		const fire = queue => {
			const [key, fn] = queue.entries().next().value;
			queue.delete(key);
			fn();
		};
		try {
			const start = () => pages.scheduleDetailAfterGesture(32, () => commits++);
			const cancel = start();
			now = 16;
			fire(frames);
			assert.strictEqual(commits, 0);
			cancel();
			assert.strictEqual(frames.size + timers.size, 0);
			start();
			now = 32;
			fire(frames);
			assert.strictEqual(commits, 0, 'another gesture restarts the quiet period');
			now = 48;
			fire(frames);
			assert.strictEqual(commits, 1, 'a visible frame can beat a throttled timer');
			assert.strictEqual(timers.size + frames.size, 0);
			start();
			now = 80;
			fire(timers);
			assert.strictEqual(commits, 2, 'detail still loads without frames');
			assert.strictEqual(frames.size, 0);
		} finally {
			global.performance = clock;
			delete global.window;
		}
	}

	{
		const page = (width, height, blockWidth, blockHeight, samplesPerPixel = 1) => ({ width, height, blockWidth, blockHeight, samplesPerPixel });
		const at = blocks => blocks.map(block => [block.x, block.y]);
		assert.deepStrictEqual(at(spreadBlocks(page(10980, 10980, 1024, 1024))),
			[1, 5, 9].flatMap(y => [1, 5, 9].map(x => [x * 1024, y * 1024])), 'nine tiles from all parts of the image');
		assert.deepStrictEqual(spreadBlocks(page(900, 700, 512, 512)).at(-1), { x: 512, y: 512, width: 388, height: 188 },
			'a block at the edge ends with the image');
		assert.strictEqual(spreadBlocks(page(8000, 9000, 8000, 10)).length, 9, 'strips are spread over the rows');
		assert.strictEqual(spreadBlocks(page(20000, 20000, 4096, 4096)).length, 1, 'huge blocks are not read nine times');
		assert.strictEqual(spreadBlocks(page(100, 100, 100, 100)).length, 1);
		console.log('✅ Blocks for the first range are spread over the image and bounded');
	}

	console.log('\n🎉 All TIFF pyramid-level policy tests passed.\n');
}

main().catch(error => {
	console.error('❌ TIFF pyramid-level policy test failed:');
	console.error(error);
	process.exit(1);
});
