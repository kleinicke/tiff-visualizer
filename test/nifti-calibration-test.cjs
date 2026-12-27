const assert = require('node:assert/strict');
(async () => {
  const { calibrationFromVolume } = await import('../out/media/modules/measure/calibration.js');
  const meta = { spatialUnit: 'mm', spacing: [2,3,4], voxelToWorld: [0,-3,0,10, 2,0,0,20, 0,0,4,30] };
  assert.deepEqual(calibrationFromVolume(meta, 'NIfTI'), { pixelWidth: 2, pixelHeight: 3, pixelDepth: 4, unit: 'mm', origin: 'volume', format: 'NIfTI' });
  assert.equal(calibrationFromVolume({ ...meta, spatialUnit: 'unknown' }, 'NIfTI'), null);
  assert.equal(calibrationFromVolume({ ...meta, voxelToWorld: [2,1,0,0, 0,3,0,0, 0,0,4,0] }, 'NIfTI'), null);
  assert.deepEqual(calibrationFromVolume({ ...meta, voxelToWorld: [] }, 'NIfTI'), { pixelWidth: 2, pixelHeight: 3, pixelDepth: 4, unit: 'mm', origin: 'volume', format: 'NIfTI' });
  console.log('NIfTI calibration: orthogonal affine, shear, unknown units and spacing fallback passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
