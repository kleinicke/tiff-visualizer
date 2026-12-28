const assert = require('node:assert/strict');
const { loadSource } = require('./lib/load-source.cjs');
const { ImageNavigation } = loadSource('media/modules/image-navigation.ts');
const { installImageLoad } = loadSource('media/modules/image-load.ts');
const { parseAutomationRequest, parsePythonCommand } = loadSource('shared/viewer-protocol.ts');
const { MeasurementResults } = loadSource('media/modules/measure/results.ts');
const { imageMeasurement, imageHistogram } = loadSource('media/modules/active-image.ts');

async function main() {
  let cancellations = 0, resets = 0, signal;
  const nav = new ImageNavigation({ cancelWorkers: () => cancellations++, resetFile: () => resets++, setSignal: next => signal = next });
  const cache = key => ({ cacheKey: key, snapshot: { restore() { restored.push(key); } } });
  const restored = [];
  const initial = nav.signal;
  const first = nav.openFile(null);
  assert.ok(initial.aborted);
  const firstSignal = signal;
  nav.openFile(cache('a'));
  assert.ok(firstSignal.aborted);
  nav.openFile(cache('b'));
  assert.equal(nav.restore('a').cacheKey, 'a');
  assert.deepEqual(restored, ['a']);
  {
    // A miss releases the candidate rather than holding a second decoded
    // image until the next switch; the outgoing file stays cached.
    const misses = new ImageNavigation({ cancelWorkers() {}, resetFile() {}, setSignal() {} });
    misses.openFile(cache('x'));
    misses.openFile(cache('y'));
    assert.equal(misses.restore('z'), null);
    assert.equal(misses.candidate, null, 'a missed candidate is released');
    assert.equal(misses.previous.cacheKey, 'y', 'the file just left stays cached');
    misses.openFile(cache('z'));
    assert.equal(misses.restore('y').cacheKey, 'y', 'switching back still restores the previous file');
  }
  {
    // Byte budget. openFile(x) leaves image x; restore(key) is the next open's lookup.
    const sized = (key, bytes) => ({ cacheKey: key, snapshot: { bytes, restore() {} } });
    const budget = new ImageNavigation({ cancelWorkers() {}, resetFile() {}, setSignal() {} }, 100);
    budget.openFile(sized('small', 60));
    assert.equal(budget.restore('large'), null);
    assert.equal(budget.previous.cacheKey, 'small');
    budget.openFile(sized('large', 101));
    assert.equal(budget.previous, null, 'an image over the budget is not kept');
    assert.equal(budget.restore('small').cacheKey, 'small', 'the candidate of this open survives the eviction');
    budget.openFile(sized('small', 60));
    assert.equal(budget.restore('large'), null, 'returning to the evicted image decodes it again');
    budget.openFile(sized('large', 101));
    assert.equal(budget.restore('small').cacheKey, 'small');
    budget.openFile(sized('small', 60));
    assert.equal(budget.restore('exact'), null);
    budget.openFile(sized('exact', 100));
    assert.equal(budget.previous.cacheKey, 'exact', 'an image at the budget is kept');
    assert.equal(budget.restore('small').cacheKey, 'small',
      'candidate and outgoing image may exceed the budget together for the length of one open');
    budget.openFile(sized('small', 60));
    assert.equal(budget.restore('exact').cacheKey, 'exact');
  }
  const cancelledBeforePlane = cancellations;
  const resetBeforePlane = resets;
  nav.changePlane();
  assert.equal(cancellations, cancelledBeforePlane, 'plane steps retain worker source caches');
  assert.equal(resets, resetBeforePlane, 'plane steps retain GPU resources and raw state');
  assert.equal(nav.restore('b'), null, 'plane changes cannot restore a file-switch cache');
  nav.changeLevel();
  assert.equal(cancellations, cancelledBeforePlane + 1);
  assert.equal(resets, resetBeforePlane, 'TIFF level transitions retain file state');
  assert.notEqual(nav.generation, first);
  const waiting = nav.waitUntilReady(nav.generation);
  nav.changePlane();
  assert.equal(await waiting, false, 'superseding navigation releases queued image actions');
  const readyGeneration = nav.generation;
  const ready = nav.waitUntilReady(readyGeneration);
  nav.markReady(readyGeneration - 1);
  nav.markReady(readyGeneration);
  assert.equal(await ready, true, 'layer additions wait for the new source to finish');
  nav.clear();
  assert.ok(nav.signal.aborted);
  assert.equal(await nav.waitUntilReady(nav.generation), false, 'cleared images cannot strand queued actions');
  nav.openFile(null);
  const failedLoad = nav.waitUntilReady(nav.generation);
  nav.markFailed(nav.generation);
  assert.equal(await failedLoad, false);
  assert.equal(nav.restore('a'), null);

  let generation = 1, installs = 0, completions = 0, contexts = 0, release;
  const result = { canvas: { getContext() { contexts++; return {}; } }, imageData: {} };
  const host = { isCurrent: value => value === generation, install() { installs++; }, complete() { completions++; }, draw: async () => {} };
  assert.equal(await installImageLoad(host, {}, result, 0), false);
  assert.equal(installs, 0, 'stale decodes never install');
  await installImageLoad(host, { _pendingRenderData: {} }, result, 1);
  assert.equal(contexts, 0, 'deferred GPU placeholder must not acquire a 2D context');
  host.draw = () => new Promise(resolve => { release = resolve; });
  const drawing = installImageLoad(host, {}, result, 1);
  generation++; release();
  assert.equal(await drawing, false);
  assert.equal(completions, 1, 'an async draw superseded by navigation must not finalize');

  const fresh = { getContext: () => ({}) }, shown = { getContext: () => assert.fail('2D context on a GPU canvas') };
  let renders = 0, draws = 0;
  const slice = usedWebGL => ({ canvas: fresh, imageData: null, renderPlane(target) {
    renders++;
    assert.equal(target, shown);
    return { imageData: {}, usedWebGL };
  } });
  host.draw = async () => { draws++; };
  assert.equal(await installImageLoad(host, {}, slice(true), 1, shown), false);
  assert.equal(renders, 0, 'a stale plane must never draw on the displayed canvas');
  const gpu = slice(true);
  await installImageLoad(host, {}, gpu, 2, shown);
  assert.equal(gpu.canvas, shown);
  assert.equal(draws, 0);
  const fallback = slice(false);
  await installImageLoad(host, {}, fallback, 2, shown);
  assert.equal(fallback.canvas, fresh, 'a declined GPU render must leave the new canvas available for 2D');
  assert.equal(draws, 1);

  const request = (operation, args) => ({ type: 'automationRequest', id: 'request-1', operation, args });
  assert.equal(parseAutomationRequest(request('pixel', { x: 0, y: 1 })).args.y, 1);
  for (const input of [request('unknown', {}), request('pixel', {x:-1,y:0}), request('region', {x:0,y:0,width:0,height:1}), request('display', {settings:{gamma:{in:NaN,out:1}}}), request('capture', {zoom:Infinity})]) assert.throws(() => parseAutomationRequest(input));
  assert.throws(() => parsePythonCommand({id:'x',operation:'display',arguments:{gamma:[1]}}));
  assert.throws(() => parsePythonCommand({id:'x',operation:'display',arguments:{value_range:[5,1]}}));
  assert.throws(() => parsePythonCommand({id:'x',operation:'select',arguments:{index:-1}}));
  assert.equal(parsePythonCommand({id:'x',operation:'display',arguments:{exposure:2,gamma:[2.2,2.2]}}).arguments.exposure, 2);

  const data = new Float32Array([-3, 4]);
  const image = { raster: {data,width:2,height:1,channels:1,isFloat:false,typeMax:32767,sourceNumericType:'int16'}, typeMin:-32768, page:2, pageCount:4, stats:{min:-3,max:4} };
  const labels = { data: new Float64Array([1, 2]), width: 2, height: 1, channels: 1, isFloat: false, typeMax: 65535 };
  assert.equal(imageMeasurement({ ...image, labels }, 'a').data, labels.data, 'a label map is measured by its numbers');
  assert.equal(imageHistogram({ ...image, labels }).rawData, imageHistogram(image).rawData, 'its histogram keeps to the displayed colours');
  const measured = imageMeasurement(image, 'a');
  const histogram = imageHistogram(image);
  assert.equal(measured.data, data); assert.equal(histogram.rawData, data);
  assert.equal(measured.typeMin, histogram.typeMin); assert.equal(measured.typeMax, histogram.typeMax);
  assert.equal(measured.page, 2); assert.equal(histogram.stats.min, -3);
  assert.equal(imageHistogram({...image,planar:[data]}).planarData[0], data);

  let source = measured, pixelWidth = 1, frames = [], changed = 0;
  global.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
  let reads = 0;
  const rois = [{id:'roi',kind:'rect',name:'region',x:0,y:0,width:2,height:1}];
  const results = new MeasurementResults({getSource:()=>{ reads++; return source; },getCalibration:()=>({pixelWidth,pixelHeight:1,unit:'px',origin:'none'}),getRois:()=>rois,provenance:()=>({pixelWidth,fileName:source.fileName}),extraColumns:()=>({batch:source.fileName}),changed:()=>changed++});
  results.collecting = true;
  results.schedule(); results.schedule();
  assert.equal(frames.length,1,'ROI drags coalesce until the next frame'); frames.shift()();
  source = {...measured,fileName:'b'}; pixelWidth=2; results.measure();
  assert.equal(results.collected.get('a').provenance.pixelWidth,1,'collected rows retain their own calibration');
  assert.equal(results.collected.get('b').provenance.pixelWidth,2);
  assert.equal(results.exportRows().length,2); assert.equal(changed,1);
  rois.length = 0;
  results.measure();
  assert.equal(reads, 2, 'empty measurement refresh must not unpack the raster');
  assert.deepEqual(results.getRows(), []);
  assert.equal(results.exportRows().length, 2, 'removing ROIs preserves collected results');
  // Unchanged ROIs reuse their rows; a rename refreshes the name only, an edit re-measures.
  let dataReads = 0;
  const cachedSource = {...measured, fileName:'c'};
  Object.defineProperty(cachedSource, 'data', { get() { dataReads++; return data; } });
  source = cachedSource; pixelWidth = 1; results.collecting = false;
  rois.push({id:'r1',kind:'rect',name:'one',x:0,y:0,width:2,height:1}, {id:'r2',kind:'ellipse',name:'two',x:0,y:0,width:2,height:1});
  results.measure();
  const firstRows = results.getRows().map(row => ({...row}));
  const readsAfterFirst = dataReads;
  assert.ok(readsAfterFirst > 0);
  results.measure();
  assert.equal(dataReads, readsAfterFirst, 'unchanged ROIs are not measured again');
  assert.deepEqual(results.getRows(), firstRows);
  rois[0].name = 'renamed';
  results.measure();
  assert.equal(dataReads, readsAfterFirst, 'a rename does not re-measure');
  assert.equal(results.getRows()[0].roiName, 'renamed');
  assert.deepEqual({...results.getRows()[0], roiName:'one'}, firstRows[0]);
  rois[0].width = 1;
  results.measure();
  assert.ok(dataReads > readsAfterFirst, 'an edited ROI is measured again');
  assert.equal(results.getRows()[0].pixelCount, 1);
  rois[0].width = 2; pixelWidth = 3;
  const beforeCalibration = dataReads;
  results.measure();
  assert.ok(dataReads > beforeCalibration, 'a calibration change re-measures');
  assert.equal(results.getRows()[0].area, 6);
  // Masks are cached by array identity: edits replace the array.
  rois.length = 0;
  rois.push({id:'m',kind:'mask',name:'mask',x:0,y:0,width:2,height:1,mask:new Uint8Array([1,1])});
  results.measure();
  const maskReads = dataReads;
  results.measure();
  assert.equal(dataReads, maskReads, 'an unchanged mask ROI is not measured again');
  const unchangedRow = results.getRows()[0];
  results.measure();
  assert.equal(results.getRows()[0], unchangedRow, 'an unchanged row is reused, not copied');
  rois[0] = {...rois[0], mask:new Uint8Array([1,0])};
  results.measure();
  assert.ok(dataReads > maskReads, 'a replaced mask is measured again');
  assert.equal(results.getRows()[0].pixelCount, 1);
  console.log('Viewer boundaries: navigation, deferred loading, protocol validation and measurement ownership passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
