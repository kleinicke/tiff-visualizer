/**
 * Regression tests for the "collection switch renders solid black" bug:
 * switching between two images in an image-collection preview (t/r keys)
 * left the newly-shown image solid black on the very first render, and only
 * an unrelated settings change (e.g. toggling normalization mode) fixed it.
 *
 * Root cause (two independent things had to both hold):
 *
 *   1. media/imagePreview.js's deferred-render completion path (the
 *      `case 'updateSettings':` handler, reached once the extension replies
 *      to a processor's initial `formatInfo` post with per-format settings)
 *      tried a WebGL2 fast-path render first. When `canRender()` returns
 *      true but the render then fails after `_ensureContext()` has already
 *      called `canvas.getContext('webgl2', ...)`, that canvas element is
 *      permanently locked to the webgl2 context type by the browser —
 *      `canvas.getContext('2d', ...)` on it returns null forever, even
 *      though a fresh canvas of the same size would work fine.
 *   2. The deferred-render CPU fallback used a raw
 *      `canvas.getContext('2d', {...})` instead of the existing
 *      `ensure2dCanvasContext()` helper (which detects exactly this and
 *      replaces the canvas element with a fresh one). Every *other* render
 *      path in the file (updateImageWithNewSettings, for every processor)
 *      already used `ensure2dCanvasContext()` — only the deferred-render
 *      completion branch was missed. So the 2D paint was silently skipped,
 *      leaving the placeholder (solid black, from `new ImageData(w, h)`)
 *      on screen, until any subsequent settings change routed through
 *      `updateImageWithNewSettings` and its `ensure2dCanvasContext()` call
 *      swapped in a working canvas.
 *
 * This file covers:
 *   - Part 1 (extension host): AppStateManager.setImageFormat() no-ops when
 *     the incoming formatType matches the current one (by design, to avoid
 *     a redundant settings push) — but FormatInfoMessageHandler must *still*
 *     unconditionally reply with an isInitialRender `updateSettings`
 *     message on every isInitialLoad formatInfo post, same-formatType or
 *     not, since that reply is what triggers the webview's deferred render
 *     at all. Verified by driving the real compiled MessageRouter +
 *     AppStateManager (out/collection-test/src/imagePreview/*.js) through two formatInfo posts
 *     of the same 'tiff-int' formatType (12-bit then 14-bit, mirroring
 *     shapes_lzw_12bps.tif / shapes_lzw_14bps.tif in an image collection).
 *     When the standalone test modules are not emitted, the same invariant is
 *     checked directly in the TypeScript source instead of silently skipping.
 *   - Part 2 (webview source invariant): the deferred-render completion
 *     branch in media/imagePreview.js must acquire its 2D context via
 *     ensure2dCanvasContext(), not a raw canvas.getContext('2d', ...), so
 *     a canvas left webgl2-locked by a failed fast-path attempt is swapped
 *     out instead of silently never being painted.
 *
 * Run with npm run test:collection-switch. The host CommonJS build stays
 * separate from the ESM viewer modules in out/media used by decoder tests.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

function testMessageFlowReplaysOnSameFormatTypeSwitch() {
	const appStateModulePath = path.join(__dirname, '..', 'out', 'collection-test', 'src', 'imagePreview', 'appStateManager.js');
	const messageHandlersModulePath = path.join(__dirname, '..', 'out', 'collection-test', 'src', 'imagePreview', 'messageHandlers.js');
	const extensionJsPath = path.join(__dirname, '..', 'out', 'collection-test', 'src', 'extension.js');

	if (!fs.existsSync(appStateModulePath) || !fs.existsSync(messageHandlersModulePath)) {
		const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'imagePreview', 'messageHandlers.ts'), 'utf8');
		const handlerStart = source.indexOf('class FormatInfoMessageHandler');
		const handlerEnd = source.indexOf('class ReadyMessageHandler', handlerStart);
		assert.ok(handlerStart !== -1 && handlerEnd > handlerStart, 'expected FormatInfoMessageHandler source');
		const handler = source.slice(handlerStart, handlerEnd);
		assert.match(
			handler,
			/if \(message\.value && message\.value\.isInitialLoad\)[\s\S]*?postMessage\(\{[\s\S]*?type: 'updateSettings'[\s\S]*?isInitialRender: true/,
			'every initial formatInfo message must unconditionally trigger its deferred render'
		);
		console.log('✅ same-formatType collection switch keeps the unconditional initial-render reply (source invariant)');
		return;
	}

	// 'vscode' only exists inside the extension host; stub the bits
	// AppStateManager/messageHandlers touch at module scope. '../extension'
	// (required lazily, only on isInitialLoad, for the output channel) is
	// also stubbed so this test doesn't need to boot the full extension.
	const originalResolve = Module._resolveFilename;
	const originalLoad = Module._load;
	Module._resolveFilename = function (request, ...rest) {
		if (request === 'vscode') { return 'vscode-stub'; }
		return originalResolve.call(this, request, ...rest);
	};
	Module._load = function (request, parent, isMain) {
		if (request === 'vscode') {
			return {
				EventEmitter: class { event = () => ({ dispose() {} }); fire() {} dispose() {} },
				workspace: { onDidChangeConfiguration: () => ({ dispose() {} }) },
			};
		}
		const resolved = (() => { try { return originalResolve.call(this, request, parent); } catch { return null; } })();
		if (resolved === extensionJsPath) {
			return { getOutputChannel: () => ({ appendLine: () => {} }) };
		}
		return originalLoad.call(this, request, parent, isMain);
	};

	try {
		delete require.cache[require.resolve(appStateModulePath)];
		delete require.cache[require.resolve(messageHandlersModulePath)];
		const { AppStateManager } = require(appStateModulePath);
		const { MessageRouter } = require(messageHandlersModulePath);

		const appStateManager = new AppStateManager();
		/** @type {any[]} */
		const sentMessages = [];
		const preview = {
			getManager: () => ({ appStateManager, settingsManager: { onDidChangeSettings: () => {} } }),
			setCurrentFormat: () => {},
			setImageDescription: () => {},
			getWebview: () => ({ postMessage: (msg) => sentMessages.push(msg) }),
		};
		const router = new MessageRouter({ updateFormatInfo: () => {} }, preview);

		const post = (bitsPerSample) => router.handle({
			type: 'formatInfo',
			value: {
				width: 100, height: 100, sampleFormat: 1, bitsPerSample,
				samplesPerPixel: 3, formatType: 'tiff-int', isInitialLoad: true,
			}
		});

		// First image: shapes_lzw_12bps.tif.
		post(12);
		let updateSettingsMsgs = sentMessages.filter(m => m.type === 'updateSettings');
		assert.strictEqual(updateSettingsMsgs.length, 1, 'first formatInfo post must get exactly one updateSettings reply');
		assert.strictEqual(updateSettingsMsgs[0].isInitialRender, true, 'the reply must set isInitialRender so the webview triggers its deferred render');

		// Switch to a second image of the SAME formatType: shapes_lzw_14bps.tif.
		// AppStateManager.setImageFormat() no-ops here (currentFormat unchanged,
		// see appStateManager.ts's "Re-activating a preview of the same format"
		// guard) — the bug would be FormatInfoMessageHandler relying on that
		// no-op's change event instead of always replying itself.
		sentMessages.length = 0;
		post(14);
		updateSettingsMsgs = sentMessages.filter(m => m.type === 'updateSettings');
		assert.strictEqual(updateSettingsMsgs.length, 1,
			'a same-formatType collection switch must still get exactly one updateSettings reply ' +
			'(this is the message that triggers the webview\'s deferred render — without it the ' +
			'newly-switched-to image stays on its black placeholder)');
		assert.strictEqual(updateSettingsMsgs[0].isInitialRender, true,
			'the same-formatType reply must also set isInitialRender');

		console.log('✅ same-formatType collection switch still gets an isInitialRender updateSettings reply (extension host)');
	} finally {
		Module._resolveFilename = originalResolve;
		Module._load = originalLoad;
	}
}

function testDeferredRenderUsesSafeCanvasContextHelper() {
	const webviewSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'imagePreview.ts'), 'utf8');

	// Isolate the deferred-render completion branch inside the
	// `case 'updateSettings':` handler: the `if (deferredImageData) { if
	// (deferredCanvasAlreadyRendered) { ... } else { <fallback> } }` block
	// that runs once a processor's performDeferredRender()/updateSettings()
	// resolves after a collection switch.
	const anchor = 'if (deferredCanvasAlreadyRendered) {';
	const anchorIndex = webviewSource.indexOf(anchor);
	assert.ok(anchorIndex !== -1, 'expected to find the deferred-render completion branch in media/imagePreview.js');
	const fallbackBranch = webviewSource.slice(anchorIndex, anchorIndex + 700);

	assert.ok(
		/}\s*else\s*{[\s\S]*ensure2dCanvasContext\(\)/.test(fallbackBranch),
		'the deferred-render CPU-fallback branch must acquire its 2D context via ensure2dCanvasContext(), ' +
		'not a raw canvas.getContext(\'2d\', ...). A WebGL fast-path attempt just above this branch may have ' +
		'already called canvas.getContext(\'webgl2\', ...) via _ensureContext() and then failed — that ' +
		'permanently locks the canvas out of 2D contexts in the browser, so only ensure2dCanvasContext()\'s ' +
		'canvas-replacement fallback can still paint the real pixels instead of leaving the black placeholder visible.'
	);

	// The raw, unsafe form must not reappear inside this specific branch.
	assert.ok(
		!/}\s*else\s*{\s*const ctx = canvas\.getContext\('2d'/.test(fallbackBranch),
		'the deferred-render CPU-fallback branch must not use a raw canvas.getContext(\'2d\', ...) call'
	);

	console.log('✅ deferred-render completion branch uses ensure2dCanvasContext() (webview canvas-context safety)');
}

function testSwitchKeepsOutgoingFrameUntilReplacementIsReady() {
	const webviewSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'imagePreview.ts'), 'utf8');
	const cssSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'imagePreview.css'), 'utf8');

	assert.match(webviewSource, /function switchToNewImage[\s\S]*?const planeChange = !!options\.planeChange;[\s\S]*?beginSeamlessImageTransition\(!planeChange\)/,
		'file and plane switches must keep the outgoing frame, with the collection indicator only on file switches');
	assert.match(webviewSource, /function navigateTiffToPage[\s\S]*?beginSeamlessImageTransition\(false\)/,
		'multi-page TIFF navigation must keep the outgoing page visible while decoding');
	assert.match(webviewSource, /_outgoingImageElement\.replaceWith\(nextImageElement\)/,
		'the completed frame must atomically replace the outgoing frame');
	assert.match(webviewSource, /function updateImageCollectionOverlay[\s\S]*?renderCollectionLoadingState\(\)/,
		'host overlay updates must preserve the collection loading state');
	assert.doesNotMatch(webviewSource, /function switchToNewImage[\s\S]*?zoomController\.scale = 'fit'/,
		'the outgoing frame zoom must not be reset while a collection replacement loads');
	assert.match(cssSource, /\.container\.image-transition-pending \.loading-indicator\s*{\s*display:\s*none;/,
		'the global loading wheel must stay hidden during an in-place transition');
	assert.match(webviewSource, /function requestCollectionNavigation[\s\S]*?toggleImageReverse/,
		'collection navigation must use a shared guarded switch request');
	assert.match(webviewSource, /bindNavigationButton\('\.collection-prev-btn', 'previous'\)/,
		'the visible previous button must be wired to collection navigation');
	assert.match(webviewSource, /bindNavigationButton\('\.collection-next-btn', 'next'\)/,
		'the visible next button must be wired to collection navigation');
	assert.match(webviewSource, /addEventListener\('pointerdown',[\s\S]*?e\.stopPropagation\(\)/,
		'collection button presses must not bubble into canvas click/zoom handling');
	assert.match(webviewSource, /window\.addEventListener\('keydown',[\s\S]*?requestCollectionNavigation\(isRightArrow \? 'next' : 'previous'\)[\s\S]*?}, true\)/,
		'physical arrow keys must be captured before focused webview controls consume them');
	assert.match(webviewSource, /collection-prev-btn[^>]*tabindex="-1"[\s\S]*collection-next-btn[^>]*tabindex="-1"/,
		'collection arrow controls must not enter the keyboard tab order');
	assert.match(webviewSource, /const logicalTiffPages = isPyramidal\(tiffProcessor\.pageDirectory\)[\s\S]*?imagePages\(tiffProcessor\.pageDirectory\)\.length[\s\S]*?logicalTiffPages > 1[\s\S]*?navigateTiffPage\(isRightArrow \? 1 : -1\)/,
		'physical arrow keys must navigate multi-page and OME-TIFF planes instead of panning');
	assert.doesNotMatch(webviewSource, /imageCollection\.totalImages > 1 \|\| tiffProcessor\.pageCount > 1/,
		'pyramid overview IFDs must not steal arrow keys from viewport scrolling');
	// Multi-page TIFF and OME-TIFF no longer have their own buttons: they are
	// ordinary controls in the one shared navigation overlay. The invariants
	// those buttons carried still apply to every control in it — stay out of
	// the Tab order, and never let a press reach the canvas zoom handlers.
	assert.match(fs.readFileSync('ui/components/NavigationRow.svelte', 'utf8'), /<input[^>]*tabindex="-1"/,
		'navigation sliders must not enter the keyboard tab order');
	assert.match(fs.readFileSync('ui/components/NavigationRow.svelte', 'utf8'), /<select[^>]*tabindex="-1"/,
		'navigation dropdowns must not enter the keyboard tab order');
	assert.match(webviewSource, /onSvelteEvent\(overlay, 'pointerdown'[\s\S]*?event\.stopPropagation\(\);/,
		'overlay presses must not bubble into canvas click/zoom handling');
	assert.match(webviewSource, /loading: loading \|\| _tiffViewportLoadCount > 0/,
		'TIFF navigation chrome must stay visibly busy during page loads and viewport tile streams');
	assert.doesNotMatch(webviewSource, /_tiffRefinementScheduled/,
		'a zoom debounce with no active request must not display the loading dot');
	assert.match(webviewSource, /const streamBlocks = provider\.isRangedSource[\s\S]*?const requests = strips && streamBlocks[\s\S]*?: streamBlocks \? missing[\s\S]*?scene\.commitRegion\(wanted, rect, rendered, strips && streamBlocks/,
		'remote COG blocks must be committed independently as their range requests complete');
	assert.match(webviewSource, /scene\.missingBaseRects\(wanted, visibleInLevel\)[\s\S]*?scene\.commitBaseRegion\(wanted, rect, rendered\)/,
		'the lowest remote overview must also be painted progressively');
	assert.match(webviewSource, /new AbortController\(\)[\s\S]*?renderRegionCanvas\(wanted\.index, rect, requestController\.signal\)/,
		'superseded remote viewport requests must be cancellable');
	assert.match(webviewSource, /renderRegion\(wanted\.index, rect, requestController\.signal[,)]/,
		'full-resolution requests must carry the viewport cancellation signal');
	assert.match(webviewSource, /renderRegion\(source\.index, sourceRect, requestController\.signal[,)]/,
		'intermediate detail requests must carry the viewport cancellation signal');
	assert.doesNotMatch(webviewSource, /viewing \$\{Math\.round\(visible\.x\)/,
		'pyramid status must not regress to the dense coordinate-and-coverage sentence');
	assert.match(webviewSource, /const restoreDefaultPosition = \(\) => \{[\s\S]*?overlayPositions\.delete\(key\);[\s\S]*?overlay\.style\.removeProperty\(property\);/,
		'floating overlays must be able to return to their stylesheet-defined home position');
	assert.match(webviewSource, /overlay\.addEventListener\('dblclick'[\s\S]*?target\.closest\('input, select, button, a, textarea'\)[\s\S]*?restoreDefaultPosition\(\);/,
		'double-clicking overlay chrome must restore its default position without hijacking controls');
	assert.match(webviewSource, /function tiffControls[\s\S]*?name: 'Page'/,
		'multi-page TIFF must contribute to the shared navigation model');
	// A DICOM series is often sparse, so navigation must never name a plane the
	// series does not contain. This used to be enforced by walking the plane
	// list from a dedicated arrow handler; the arrows are now an ordinary
	// navigable control, and the same invariant is held by snapping the desired
	// coordinate onto a real plane. Assert the mechanism, not the old function.
	assert.match(webviewSource, /function snapToDatasetPlane[\s\S]*?for \(const plane of series\.planes\)[\s\S]*?return best \? \{ \.\.\.best \} : desired;/,
		'dataset navigation must resolve a desired coordinate onto a plane that exists');
	assert.match(webviewSource, /function datasetControls[\s\S]*?datasetCoordinates = snapToDatasetPlane\(/,
		'stepping a dataset axis must go through the plane snap rather than setting a raw coordinate');

	// --- Navigation-overlay regressions -----------------------------------
	// Every assertion below is a bug that shipped at least once. They are cheap
	// to keep and each one names the symptom, because the symptom is what a
	// future refactor will reintroduce.

	// The controls must survive a switch. Hiding them at the START of a load
	// blanked them for the whole decode, and for a host-message-driven overlay
	// (a DICOM manifest) they never came back.
	assert.doesNotMatch(webviewSource, /const format = resolveFormat\(resourceUri, formatHint\);\s*\n\s*hideNavOverlay\(\);/,
		'the navigation overlay must not be hidden before the incoming format is known');
	assert.match(webviewSource, /NAVIGABLE_KINDS[\s\S]{0,200}?if \(!planeChange && \(!format \|\| !NAVIGABLE_KINDS\.includes\(format\.kind\)\)\) \{\s*\n\s*hideNavOverlay\(\);/,
		'only a format that can never navigate may clear the overlay on load');
	assert.match(webviewSource, /function switchToNewImage[\s\S]*?releaseNavOverlay\(\);/,
		'a real switch must release overlay ownership without hiding it');
	assert.match(webviewSource, /if \(navOwner === owner \|\| navOwner === null\) \{ hideNavOverlay\(owner\); \}/,
		'an unclaimed overlay must be clearable by the incoming format');

	// Rows are reused so a drag survives the reload it triggers; their
	// listeners must therefore read the CURRENT spec, not the one they were
	// built with, or a slider moves a single step and then appears stuck.
	assert.match(fs.readFileSync('ui/components/NavigationRow.svelte', 'utf8'), /spec\.go\(displayed\)/,
		'row listeners must dispatch through the live spec, not a build-time closure');
	assert.match(webviewSource, /function renderNavOverlay[\s\S]*?navigationView\.update\(navigationModel\);/,
		'each render must refresh the spec stored on a reused row');

	// The container's zoom/pan handlers listen on mouse events, which are a
	// separate stream from the pointer events used for dragging.
	assert.match(webviewSource, /for \(const type of \['mousedown', 'click', 'dblclick', 'wheel'\][\s\S]{0,160}?stopPropagation\(\)/,
		'overlay mouse events must not reach the canvas zoom handlers');

	// `transform` shifts getBoundingClientRect but not `style.left`, so a
	// centred overlay jumped half its width on grab.
	assert.match(webviewSource, /const place = \(x: number, y: number\) => \{[\s\S]*?overlay\.style\.transform = 'none';/,
		'dragging must neutralize the centring transform before writing left/top');

	// A name whose length changes with the value re-sizes the reading cell and
	// drags the slider with it. That was fixed once for CZI, lost in the
	// overlay consolidation, and fixed again: names live in the control that
	// carries them (a dropdown), never after a slider.
	assert.doesNotMatch(webviewSource, /valueSuffix/,
		'nothing may be appended after a slider reading');
	assert.match(fs.readFileSync('ui/components/NavigationRow.svelte', 'utf8'), /\{displayed \+ 1\} \/ \{spec\.size\}/,
		'a slider reading must be exactly "n / total"');
	// One rule for the widget, applied by every format: named values are a
	// dropdown, unnamed values are a slider.
	// ONE conversion, used by every source. A source supplies names or it does
	// not; nothing downstream knows which format it came from.
	assert.match(webviewSource, /function controlsFromSelectors[\s\S]*?labels: selector\.labels && selector\.labels\.length === selector\.size/,
		'a single conversion must decide dropdown-vs-slider from the data alone');
	assert.doesNotMatch(webviewSource, /function (planeControlsFromSelectors|datasetControls|netcdfControls|tiffControls)[\s\S]{0,900}?document\.createElement/,
		'no control source may build DOM: widgets belong to the shared renderer');

	// Clicking a plane DROPDOWN must not disable the shortcuts. A <select> was
	// classed as "typing", so merely focusing one — without choosing anything —
	// made the keydown handler bail and every navigation key stopped working.
	assert.match(webviewSource, /const isEditableEventTarget[\s\S]*?if \(target\.closest\('\.nav-overlay'\)\) \{ return false; \}/,
		'navigation controls must never count as text entry');
	// A native dropdown opens its popup on pointerDOWN and keeps it only while
	// focused, so blurring on pointerUP closed the list before it was usable.
	assert.doesNotMatch(webviewSource, /addEventListener\('pointerup'[\s\S]{0,400}?HTMLSelectElement/,
		'a dropdown must not be blurred on pointerup or its popup closes immediately');
	assert.match(cssSource, /\.dataset-overlay select:focus[\s\S]{0,200}?outline: none;/,
		'navigation controls must not show a focus ring');
	assert.match(webviewSource, /window\.addEventListener\('keydown'[\s\S]*?\}, true\);/,
		'the navigation keydown handler must run in capture, ahead of any focused control');

	console.log('✅ collection switches retain the outgoing frame, persistent loading UI, and isolated navigation controls');
}

function testNetCdfControlsUseSeamlessReloads() {
	const webviewSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'imagePreview.ts'), 'utf8');
	// NetCDF builds its controls into the one shared navigation model rather
	// than owning an overlay: the Variable dropdown first, then one control per
	// non-spatial dimension.
	assert.match(webviewSource, /function netcdfControls[\s\S]*?name: 'Variable'[\s\S]*?labels: names/,
		'NetCDF must expose the variable choice as a named dropdown control');
	assert.match(webviewSource, /function netcdfControls[\s\S]*?for \(const selector of readSelectors\(metadata\)\)/,
		'NetCDF must expose one control per non-spatial dimension');
	assert.match(webviewSource, /function reloadNetCdfSelection[\s\S]*switchToNewImage\(src, resourceUri, \{ formatHint: settingsManager\.settings\.formatHint, netcdfOptions:/,
		'NetCDF selection changes must use the seamless image replacement path');
	assert.match(webviewSource, /handleScientificArray\(netcdfProcessor, uri, gen, \{ \.\.\.\(netcdfOptions \|\| netcdfSelection\)/,
		'NetCDF variable/dimension options must reach its decoder');
	console.log('✅ NetCDF variable and dimension controls use seamless decoder reloads');
}

/**
 * Turning the scale bar off must last for the session.
 *
 * It used to live only on the webview's overlay object, which is rebuilt every
 * time a webview is created — opening another image, moving a tab, an
 * extension-host restart — so the setting silently came back on. It is a
 * preference about how the user reads images, not a property of one file.
 */
function testScaleBarIsASessionPreference() {
	const settingsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'imagePreview', 'imageSettings.ts'), 'utf8');
	const panelSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'modules', 'measure-panel.ts'), 'utf8');
	const previewSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'imagePreview', 'imagePreview.ts'), 'utf8');
	const webviewSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'imagePreview.ts'), 'utf8');

	assert.match(webviewSource, /scaleBarOn && calibrated \? 'Hide Scale Bar' : 'Show Scale Bar'[\s\S]{0,260}?tiffVisualizer\.toggleScaleBar/,
		'the viewer menu entry names what it does next and goes through the host, which owns the flag');
	assert.match(webviewSource, /measureCalibration\.origin !== 'none' && roiOverlay\.hasCustomScaleBarPosition\(\)[\s\S]{0,200}?Reset Scale Bar Position/,
		'a moved scale bar can still be put back from the viewer menu');
	assert.match(webviewSource, /scaleBarPosition: roiOverlay\.getScaleBarPosition\(\)/,
		'a moved scale bar must persist with the webview across image switches and reloads');
	assert.match(webviewSource, /persistedState\.scaleBarPosition[\s\S]{0,120}?roiOverlay\.setScaleBarPosition/,
		'the persisted viewport-relative scale-bar position must be restored');
	assert.doesNotMatch(panelSource, /'Show scale bar'/,
		'the scale-bar toggle must not remain buried in the measurement panel');

	assert.match(settingsSource, /toggleScaleBar\(\): boolean \{[\s\S]*?_fireSettingsChanged\(\);/,
		'the host must own the scale-bar flag and announce changes to every preview');
	assert.match(previewSource, /public toggleScaleBar\(\): void \{[\s\S]*?settingsManager\.toggleScaleBar\(\)/,
		'the command must flip the session flag, not one webview\'s local copy');
	assert.match(previewSource, /showScaleBar: this\._manager\.settingsManager\.getShowScaleBar\(\)/,
		'the flag must ride along with the settings sent to a webview');
	assert.match(webviewSource, /message\.settings\?\.showScaleBar === 'boolean'[\s\S]{0,120}?roiOverlay\.setShowScaleBar/,
		'a webview must adopt the session flag from every settings update');
	// A NEW webview is bootstrapped from `data-settings` in its HTML and never
	// receives an `updateSettings` message first, so handling only the message
	// left every freshly opened image drawing the bar again.
	assert.match(webviewSource, /typeof settingsManager\.settings\.showScaleBar === 'boolean'[\s\S]{0,120}?roiOverlay\.setShowScaleBar/,
		'a webview must adopt the session flag from its bootstrap settings too');
	assert.match(previewSource, /const extendedSettings = \{[\s\S]*?\.\.\.settings,/,
		'bootstrap settings must carry the same payload the message path sends');

	console.log('✅ scale-bar visibility is a session preference, not per-webview state');
}

function testViewModeAndAcceleratorConsistency() {
	const webviewSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'imagePreview.ts'), 'utf8');
	const settingsSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'modules', 'settings-manager.ts'), 'utf8');
	const commandsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'imagePreview', 'commands.ts'), 'utf8');

	assert.doesNotMatch(webviewSource, /renderNormalWithWebGpu/,
		'normal image viewing must use the processor direct-render path without an offscreen WebGPU composition/canvas copy');
	assert.match(webviewSource, /if \(tiffProcessor\._pendingRenderData\)[\s\S]*?targetCanvas: canvas/,
		'initial normal rendering must target the visible canvas directly');
	assert.match(settingsSource, /gpuAccelerationChanged[\s\S]*?\[gpuAccelerationChanged, 'gpuAcceleration'\]/,
		'live GPU configuration changes must be tracked and cause a rerender');
	assert.match(webviewSource, /changes\.changedKeys\.includes\('gpuAcceleration'\)[\s\S]*?coldResetLayerCompositorBackends\(\)[\s\S]*?selectAutomaticLayerBackend/,
		'automatic Layers rendering must reselect and release its backend when GPU acceleration changes');

	const histogramStart = webviewSource.indexOf('function scheduleLayerHistogramRefresh');
	const histogramEnd = webviewSource.indexOf('/**', histogramStart + 20);
	const histogramHelper = webviewSource.slice(histogramStart, histogramEnd);
	assert.match(histogramHelper, /^function scheduleLayerHistogramRefresh[\s\S]*?if \(!histogramOverlay\.getVisibility\(\)/,
		'Layers histogram work must begin with the hidden-state guard');
	assert.ok(
		histogramHelper.indexOf('if (!histogramOverlay.getVisibility()') < histogramHelper.indexOf("document.createElement('canvas')"),
		'the hidden-state guard must run before any histogram canvas allocation'
	);
	assert.match(histogramHelper, /const maxPixels = 262_144/,
		'visible Layers histogram sampling must remain explicitly bounded');

	assert.match(commandsSource, /selectForCompare[\s\S]*?activePreview\.getCurrentImage\(\)/,
		'comparison selection must use the displayed collection/dataset image');
	assert.match(commandsSource, /compareWithSelected[\s\S]*?'vscode\.openWith'[\s\S]*?vscode\.ViewColumn\.Beside/,
		'full-feature comparison must use native VS Code side-by-side editor groups');
	assert.match(commandsSource, /getViewMode\(\) === 'layers'[\s\S]*?Add Image as Layer/,
		'collection commands must explain the Layers View restriction');

	console.log('✅ normal views render directly, Layers retain automatic GPU selection, and live histograms stay bounded');
}

function testContainerStateBelongsToTheCollectionEntry() {
	const originalLoad = Module._load;
	const { URI } = require('vscode-uri');
	Module._load = function (request, ...args) {
		if (request === 'vscode') return { Uri: URI, EventEmitter: class { event = () => {}; } };
		return originalLoad.call(this, request, ...args);
	};
	try {
		const { ImagePreview } = require('../out/collection-test/src/imagePreview/imagePreview.js');
		const preview = Object.create(ImagePreview.prototype);
		const first = URI.file('/collection/first.dcm');
		const second = URI.file('/collection/second.dcm');
		preview._imageCollection = [first, second];
		preview._collectionDatasets = new Map();
		preview._manager = { getResourceFormatHint: uri => uri === second ? 'png' : undefined };
		preview._currentImageIndex = 0;
		preview._webviewEditor = { webview: { asWebviewUri: uri => uri } };
		preview.ensureLocalResourceRoots = () => {};
		// Collection messages posted before the webview exists can be lost.
		// A new page must get its current position even before it takes focus.
		const { MessageRouter } = require('../out/collection-test/src/imagePreview/messageHandlers.js');
		const sent = [];
		preview.previewState = 1; // Visible, not the active editor.
		preview._manager.appStateManager = { histogramState: { isVisible: false }, metadataVisible: false };
		preview._webviewEditor.webview.postMessage = message => sent.push(message);
		preview.syncHistogramStatusBar = () => {};
		preview.sendDatasetManifest = () => {};
		new MessageRouter({}, preview).handle({ type: 'get-initial-data' });
		assert.deepStrictEqual(sent.find(m => m.type === 'updateImageCollectionOverlay')?.data,
			{ currentIndex: 0, totalImages: 2, show: true }, 'a ready webview must know its collection');
		delete preview.sendDatasetManifest;
		preview.updateImageCollectionOverlay = () => {};
		const messages = [];
		preview.postViewerMessage = message => messages.push(message);
		preview.registerDicomFrames(3);
		assert.equal(preview.datasetManifest.series[0].planes.length, 3);
		preview._datasetCurrentResource = first;
		preview._currentImageIndex = 1;
		preview.postSwitchToImage(second, undefined, 0, undefined);
		assert.equal(preview.datasetManifest, undefined);
		assert.equal(preview.getCurrentImage().toString(), second.toString());
		assert.equal(messages.at(-1).collection.totalImages, 2);
		assert.equal(messages.at(-1).formatHint, 'png', 'a switch carries the format its content was recognised as');
		preview._resource = first;
		const refreshed = [];
		preview.render = () => refreshed.push('page');
		preview.switchToImageAtIndex = index => refreshed.push(index);
		preview.onResourceChange();
		assert.deepEqual(refreshed, [], 'an edit to the background file cannot steal the current selection');
		preview._currentImageIndex = 0;
		preview.onResourceChange();
		assert.deepEqual(refreshed, [0], 'editing the visible file keeps the collection open');
		preview._currentImageIndex = 1;
		delete preview.switchToImageAtIndex;
		preview.registerDicomFrames(5);
		assert.equal(preview.datasetManifest.series[0].planes.length, 5);
		assert.equal(preview.datasetManifest.series[0].planes[0].resourceUri, second.toString());
		assert.deepEqual(preview.imageCollection, [first, second]);
		// An explicitly opened folder contains separate single-frame resources;
		// reopening the first file cannot rediscover its sibling slices.
		const folder = {
			id: 'folder-study', kind: 'dicom', label: 'Folder study',
			initialSeriesIndex: 0, initialCoordinates: { z: 0 },
			series: [{ id: 'series', label: 'Series', axes: [{ key: 'z', label: 'Z', size: 2 }],
				planes: [first, URI.file('/study/slice-2.dcm')].map((uri, z) => ({
					coordinates: { z }, resourceUri: uri.toString(), format: 'dicom', frameIndex: 0,
				})) }],
		};
		preview._currentImageIndex = 0;
		preview.setDatasetManifest(folder);
		preview._currentImageIndex = 1;
		preview.postSwitchToImage(second, undefined, 0, undefined);
		assert.equal(preview.datasetManifest.series[0].planes.length, 5);
		preview._currentImageIndex = 0;
		preview.postSwitchToImage(first, undefined, 0, undefined);
		assert.equal(preview.datasetManifest, folder);
		assert.equal(messages.at(-2).type, 'switchToImage');
		assert.equal(messages.at(-1).type, 'setDataset');
		assert.equal(messages.at(-1).manifest.series[0].planes[1].resourceUri, 'file:///study/slice-2.dcm');
		console.log('✅ switching container entries clears the outgoing dataset and registers the incoming file');
	} finally { Module._load = originalLoad; }
}

async function testRetainedCollection() {
	const { URI } = require('vscode-uri');
	const { ImagePreview } = require('../out/collection-test/src/imagePreview/imagePreview.js');
	const preview = Object.create(ImagePreview.prototype);
	const first = URI.file('/images/first.png');
	const second = URI.file('/images/second.png');
	preview._resource = first;
	preview._imageCollection = [first, second];
	preview._currentImageIndex = 0;
	preview._switchGeneration = 0;
	preview._webviewEditor = { active: true, webview: { asWebviewUri: uri => uri } };
	preview._preloadedImageData = new Map();
	preview._collectionDatasets = new Map();
	preview._binarySizeStatusBarEntry = { show(_owner, size) { shown = size; } };
	preview.offerPrefetch = () => {};
	const files = new Map([[first, { size: 33, mtime: 1 }], [second, { size: 77, mtime: 2, localRevision: 'v1' }]]);
	let shown, probes = 0;
	preview._manager = {
		getResourceFormatHint() {},
		statResource: async uri => files.get(uri),
		identifyResource: async uri => { probes++; return { stat: files.get(uri) }; },
	};
	const switches = [];
	preview.postViewerMessage = message => {
		if (message.type === 'switchToImage') { switches.push(message.resourceUri); }
		return Promise.resolve(true);
	};
	const settle = () => new Promise(resolve => setImmediate(resolve));
	preview.switchToImageAtIndex(1);
	await settle();
	assert.equal(shown, 77, 'the status bar follows a small file even without a source push');
	await preview.refreshCollection();
	await settle();
	assert.equal(probes, 1, 'refocusing a retained image only checks its revision');
	assert.deepEqual(switches, [second.toString()]);
	files.get(second).localRevision = 'v2';
	await preview.refreshCollection();
	await settle();
	assert.equal(switches.length, 2, 'same size and time, new local file');
	await preview.refreshCollection(true);
	await settle();
	assert.equal(switches.length, 3, 'a new page still needs the selected entry');

	let finish;
	preview._manager.statResource = () => new Promise(resolve => { finish = resolve; });
	const check = preview.refreshCollection();
	preview.switchToImageAtIndex(0);
	finish(undefined);
	await check;
	await settle();
	assert.equal(switches.length, 4, 'a stale check cannot reopen the outgoing image');
	assert.equal(shown, 33);
	assert.equal(switches.at(-1), first.toString());
	console.log('✅ retained collection viewers validate the active file without resetting it');
}

async function testInterruptedWebviewStartup() {
	const { WebviewStartup } = require('../out/collection-test/src/imagePreview/webviewStartup.js');
	const startup = new WebviewStartup({});
	function open(viewType = 'preview') {
		let reply = () => {};
		let close = () => {};
		const wait = startup.track({
			viewType,
			webview: {
				onDidReceiveMessage(fn) {
					reply = fn;
					return { dispose() { reply = () => {}; } };
				},
			},
			onDidDispose(fn) {
				close = fn;
				return { dispose() { close = () => {}; } };
			},
		}, {});
		return { wait, reply: () => reply(), close: () => close() };
	}

	const first = open();
	assert.strictEqual(first.wait, undefined);
	const other = open();
	assert.strictEqual(other.wait, undefined, 'no interruption yet');
	first.close();
	first.reply();
	const replacement = open();
	assert.ok(replacement.wait, 'a late reply from the closed page does not count');
	assert.strictEqual(open('another editor').wait, undefined);
	await replacement.wait;
	replacement.reply();
	other.close();
	replacement.close();
	assert.strictEqual(open().wait, undefined, 'a warm webview is never delayed');
}

async function testStalledWebviewRecovery() {
	const { WebviewStartup } = require('../out/collection-test/src/imagePreview/webviewStartup.js');
	const uri = { toString: () => 'file:///test' };
	class TabInputCustom {
		viewType = 'preview';
		uri = uri;
	}
	const retry = async (scenario) => {
		const calls = [];
		const tab = {
			label: 'test', input: new TabInputCustom(), isPreview: true,
			isDirty: scenario === 'dirty', isPinned: scenario === 'pinned', group: { viewColumn: 1 },
		};
		const group = { activeTab: tab };
		const host = {
			TabInputCustom,
			window: {
				tabGroups: {
					activeTabGroup: group,
					async close(target) {
						assert.strictEqual(target, tab);
						calls.push('close');
						return scenario !== 'refused';
					},
				},
				async showWarningMessage(_message, action) {
					calls.push(action);
					if (scenario === 'switched') group.activeTab = { ...tab };
					if (scenario === 'loaded') reply();
					if (scenario === 'closed') close();
					return scenario === 'dismissed' ? undefined : action;
				},
			},
			commands: { async executeCommand(...args) { calls.push(args); } },
		};
		const startup = new WebviewStartup(host, 0);
		let reply = () => {};
		let close = () => {};
		const open = () => startup.track({
			viewType: 'preview', active: true, visible: scenario !== 'hidden', viewColumn: 1,
			webview: {
				html: scenario === 'probing' ? '' : '<body/>',
				onDidReceiveMessage(fn) { reply = fn; return { dispose() {} }; },
			},
			onDidDispose(fn) { close = fn; return { dispose() {} }; },
		}, uri);
		open();
		if (scenario !== 'first') {
			close();
			const waiting = open();
			if (scenario === 'answered') reply();
			if (scenario === 'disposed') close();
			await waiting;
		}
		await new Promise(resolve => setTimeout(resolve, 0));
		return calls;
	};

	const button = 'Reopen Preview';
	const noPrompt = ['first', 'answered', 'disposed', 'probing', 'hidden', 'dirty', 'pinned'];
	const noReopen = ['dismissed', 'switched', 'loaded', 'closed'];
	await Promise.all([
		...noPrompt.map(async state => assert.deepStrictEqual(await retry(state), [], state)),
		...noReopen.map(async state => assert.deepStrictEqual(await retry(state), [button], state)),
		retry('refused').then(calls => assert.deepStrictEqual(calls, [button, 'close'])),
		retry('silent').then(calls => assert.deepStrictEqual(calls, [
			button, 'close', ['vscode.openWith', uri, 'preview', { viewColumn: 1, preview: true }],
		])),
	]);
}

async function testClosedPreview() {
	const { ImagePreview } = require('../out/collection-test/src/imagePreview/imagePreview.js');
	const preview = Object.create(ImagePreview.prototype);
	// VS Code throws if a delayed probe touches the webview after disposal.
	preview._webviewEditor = { get webview() { throw new Error('Already closed'); } };
	let finish;
	preview._manager = { identifyResource: () => new Promise(resolve => { finish = resolve; }) };
	const html = preview.getWebviewContents('probe');
	preview._isDisposed = true;
	finish({});
	assert.strictEqual(await html, '');
	assert.strictEqual(await preview.postViewerMessage({ type: 'resetZoom' }), false);
	console.log('✅ closing during a file probe prevents late webview access');
}

async function testRawPreviewHandoff() {
	// A large desktop TIFF's host preview starts with the webview, not when the
	// page asks: render() pushes the page's source at once, and the page inbox
	// (shared/viewer-inbox.ts) keeps the preview chunk until the bootstrap
	// listens. One job per page; a replaced page's job stops and its result
	// never reaches the new page.
	const { ImagePreview } = require('../out/collection-test/src/imagePreview/imagePreview.js');
	const source = require('../out/collection-test/src/imagePreview/source-push.js');
	const originalStart = source.startRawPreview;
	const originalPush = source.pushSource;
	const jobs = [];
	const pushes = [];
	const messages = [];
	const preview = Object.create(ImagePreview.prototype);
	preview._webviewEditor = { webview: {} };
	preview._pushableSources = new Map();
	preview._remoteRanges = new Map();
	preview._rawFiles = new Map();
	preview._sourcePushGeneration = 0;
	preview.previewState = 1;
	preview.updateStatusBar = () => {};
	preview.extensionResource = () => ({ fsPath: 'decoder.wasm' });
	preview.postViewerMessage = async message => { messages.push(message); return true; };
	preview.getWebviewContents = async token => {
		preview.registerPushableSource(token, { fsPath: 'large.tif' }, 520000001, 'raw-preview');
		return token;
	};
	const disk = { mtimeMs: 123.5, size: 512 * 1024 * 1024 + 4096, dev: 1, ino: 2, ctimeMs: 124.42 };
	source.startRawPreview = () => {
		const job = { cancelled: false, cancel() { this.cancelled = true; } };
		job.result = new Promise(resolve => { job.finish = () => resolve({
			layout: { ...disk }, head: new Uint8Array(16), data: Uint8Array.of(7, 42), min: 7, max: 42,
		}); });
		jobs.push(job);
		return job;
	};
	source.pushSource = (_webview, _resource, token, _size, offset) => { pushes.push({ token, offset }); };
	const settle = () => new Promise(resolve => setImmediate(resolve));
	try {
		await preview.render();
		const firstPage = preview._webviewEditor.webview.html;
		assert.strictEqual(jobs.length, 1, 'the preview starts with the webview, before the page asks');
		jobs[0].finish();
		await settle();
		assert.strictEqual(messages.length, 1, 'the preview is pushed without waiting for a page request');
		assert.strictEqual(messages[0].type, 'sourceChunk');
		assert.strictEqual(messages[0].token, firstPage);
		assert.strictEqual(messages[0].offset, 0);
		assert.deepStrictEqual(messages[0].rawPreview.pixels, Uint8Array.of(7, 42));
		assert.deepStrictEqual(pushes, [], 'a delivered preview replaces the whole-source push');
		// A stalled page asks again from its offset without a preview: no second job.
		await preview.onSourceRequest({ token: firstPage, offset: 0, allowPreview: false });
		assert.strictEqual(jobs.length, 1, 'a re-request does not start another preview');
		assert.deepStrictEqual(pushes, [{ token: firstPage, offset: 0 }]);
		const range = new AbortController();
		preview._remoteRanges.set('remote-range-1', range);
		await preview.render();
		assert.ok(range.signal.aborted, 'a page replacement also stops range requests');
		assert.strictEqual(preview._remoteRanges.size, 0);
		await preview.render();
		assert.strictEqual(jobs.length, 3, 'one preview per page');
		assert.ok(jobs[1].cancelled, 'a replaced page stops its preview');
		jobs[1].finish();
		await settle();
		assert.strictEqual(messages.length, 1, 'a stale result cannot reach a new page');
		assert.ok(!jobs[2].cancelled, 'the current page keeps its preview');
		preview.getWebviewContents = async token => {
			preview.registerPushableSource(token, { fsPath: 'depth.png' }, 24_000_000, 'on-request');
			return token;
		};
		await preview.render();
		const png = preview._webviewEditor.webview.html;
		assert.strictEqual(pushes.length, 1, 'exact samples wait for the native PNG');
		await preview.onSourceRequest({ token: png, offset: 0 });
		assert.deepStrictEqual(pushes[1], { token: png, offset: 0 });
		await preview.render();
		await preview.onSourceRequest({ token: png, offset: 0 });
		assert.strictEqual(pushes.length, 2, 'a late request from a replaced page cannot interrupt the current one');
		// An invalid or superseded range request must likewise leave
		// the current range and its cancellation token alone.
		preview._rangePush = { token: 'active', id: 8 };
		preview._webviewEditor.webview.postMessage = preview.postViewerMessage;
		const generation = preview._rangePushGeneration = 9;
		const active = preview._webviewEditor.webview.html;
		for (const [token, id, offset] of [[png, 1, 0], [active, null, 0], [active, 'invalid', 0],
			[active, 1, -1], [active, 1, null], [active, 1, 24_000_000]]) {
			preview.onSourceRangeRequest({ type: 'sourceRangeRequest', token, id, offset, length: 10 });
			assert.strictEqual(preview._rangePushGeneration, generation);
			assert.deepStrictEqual(preview._rangePush, { token: 'active', id: 8 });
		}
		const originalRange = source.pushSourceRange;
		try {
			const ranges = [];
			source.pushSourceRange = (_webview, resource, size, token, id, offset, length, current, mtime) => {
				ranges.push([resource.fsPath, size, token, id, offset, length, current(), mtime]);
			};
			const token = 'page-only';
			preview.registerPushableSource(token, { fsPath: 'stack.tif' }, 100000000, 'ranges-only', 5678);
			await preview.onSourceRequest({ token, offset: 0 });
			assert.equal(pushes.length, 2, 'a page-only offer cannot send the entire stack');
			preview.onSourceRangeRequest({ type: 'sourceRangeRequest', token, id: 42, offset: 8192, length: 24000000 });
			assert.deepEqual(ranges, [['stack.tif', 100000000, token, 42, 8192, 24000000, true, 5678]]);
		} finally { source.pushSourceRange = originalRange; }
		const open = preview.getWebviewContents;
		let release;
		preview.getWebviewContents = async token => {
			await new Promise(resolve => { release = resolve; });
			return open(token);
		};
		const older = preview.render();
		preview.getWebviewContents = open;
		await preview.render();
		const latest = preview._webviewEditor.webview.html;
		release();
		await older;
		assert.strictEqual(preview._webviewEditor.webview.html, latest, 'an earlier render cannot replace a newer one');
		await preview.onSourceRequest({ token: latest, offset: 0 });
		assert.deepStrictEqual(pushes[2], { token: latest, offset: 0 });
		assert.strictEqual(jobs.length, 3, 'a PNG request never starts a TIFF preview job');

		// The initial open and a later collection switch plan the same file.
		// A prefetch, a non-TIFF request and a retry each need whole bytes.
		const { URI } = require('vscode-uri');
		const prefix = new Uint8Array(38);
		prefix.set([73, 73, 42, 0, 8, 0, 0, 0, 2]);
		prefix.set([0, 1, 4, 0, 1, 0, 0, 0, 0, 64], 10);
		prefix.set([1, 1, 4, 0, 1, 0, 0, 0, 0, 32], 22);
		const stat = { size: disk.size, mtime: 123, localRevision: source.fileRevision(disk) };
		preview._manager = {
			identifyResource: async () => ({ stat, prefix }),
			getResourceFormatHint: () => undefined,
		};
		const large = URI.file('/images/large.tif');
		const { source: offered, revision } = await preview.sourceOffer(large);
		assert.equal(offered.previewToken, undefined);
		assert.equal(offered.size, stat.size);
		assert.equal(preview._pushableSources.get(offered.token).version, stat.localRevision);
		assert.equal(await preview.pushableStat(large, source.PREFETCH_MAX_BYTES), undefined);
		assert.equal(jobs.length, 3, 'a collection offer alone starts no worker');
		const request = { token: offered.token, offset: 0 };
		const delivered = preview.onSourceRequest({ ...request, allowPreview: true });
		assert.equal(jobs.length, 4, 'request a file preview when switching to an oversized TIFF');
		jobs.at(-1).finish();
		await delivered;
		assert.deepEqual(messages.at(-1).rawPreview.pixels, Uint8Array.of(7, 42));
		assert.equal(preview._rawFiles.get(offered.token).resource, large, 'detail requests use the switched file');
		assert.equal(pushes.length, 3, 'a switched preview replaces the whole-source push');
		await preview.onSourceRequest(request);
		assert.deepEqual(pushes.at(-1), request, 'an ordinary read of the same file still receives every byte');

		const again = await preview.sourceOffer(large);
		assert.equal(again.source.previewToken, offered.token, 'the same file can restore its preview and still zoom');
		assert.equal(again.revision, revision);
		assert.notEqual(again.source.token, offered.token, 'fallback can request fresh bytes');
		stat.localRevision = source.fileRevision({ ...disk, ino: 3 });
		assert.equal((await preview.sourceOffer(large)).source.previewToken, undefined, 'replacement with the same timestamp');

		stat.mtime = 9999;
		stat.localRevision = source.fileRevision({ ...disk, mtimeMs: 9999 });
		const replacement = await preview.sourceOffer(large);
		assert.notEqual(replacement.revision, revision);
		assert.equal(replacement.source.previewToken, undefined);
		const newer = { token: replacement.source.token, offset: 0 };
		const refused = preview.onSourceRequest({ ...newer, allowPreview: true });
		jobs.at(-1).finish();
		await refused;
		assert.deepEqual(pushes.at(-1), newer, 'mismatched preview falls back to the revision-checked source');
		assert.equal(preview._rawFiles.has(newer.token), false);

		prefix[31] = 16;
		const smaller = await preview.sourceOffer(URI.file('/images/wide.tif'));
		await preview.onSourceRequest({ token: smaller.source.token, offset: 0, allowPreview: true });
		assert.deepEqual(pushes.at(-1), { token: smaller.source.token, offset: 0 });
		assert.equal(jobs.length, 5, 'a TIFF that fits at full resolution needs no preview worker');
		prefix[31] = 32;
		stat.mtime = 123;
		stat.localRevision = source.fileRevision(disk);
		const openPreview = async file => {
			const { source: next } = await preview.sourceOffer(file);
			const done = preview.onSourceRequest({ token: next.token, offset: 0, allowPreview: true });
			jobs.at(-1).finish();
			await done;
			return next.token;
		};
		const b = await openPreview(URI.file('/images/b.tif'));
		const a = await openPreview(large);
		assert.deepEqual([...preview._rawFiles.keys()], [b, a], 'a newer preview replaces the old token for the same file');
		assert.equal((await preview.sourceOffer(large)).source.previewToken, a);
		const c = await openPreview(URI.file('/images/c.tif'));
		assert.deepEqual([...preview._rawFiles.keys()], [a, c], 'keep just the active file and its predecessor');
		console.log('✅ desktop TIFF previews start with the webview, are pushed once and discarded on replacement');
	} finally {
		preview.cancelRawPreview();
		source.startRawPreview = originalStart;
		source.pushSource = originalPush;
	}
}

async function main() {
	console.log('🧪 Running collection-switch render regression tests...\n');
	testMessageFlowReplaysOnSameFormatTypeSwitch();
	testContainerStateBelongsToTheCollectionEntry();
	await testRetainedCollection();
	await testInterruptedWebviewStartup();
	await testStalledWebviewRecovery();
	await testClosedPreview();
	await testRawPreviewHandoff();
	testDeferredRenderUsesSafeCanvasContextHelper();
	testSwitchKeepsOutgoingFrameUntilReplacementIsReady();
	testNetCdfControlsUseSeamlessReloads();
	testScaleBarIsASessionPreference();
	testViewModeAndAcceleratorConsistency();
	console.log('\n🎉 All collection-switch render tests passed.\n');
}

main();
