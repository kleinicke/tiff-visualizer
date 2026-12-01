const assert = require('node:assert/strict');
(async () => {
  const { calibrationFromNifti } = await import('../out/media/modules/measure/calibration.js');
  const meta = { spatialUnit: 'mm', spacing: [2,3,4], voxelToWorld: [0,-3,0,10, 2,0,0,20, 0,0,4,30] };
  assert.deepEqual(calibrationFromNifti(meta), { pixelWidth: 2, pixelHeight: 3, pixelDepth: 4, unit: 'mm', origin: 'nifti' });
  assert.equal(calibrationFromNifti({ ...meta, spatialUnit: 'unknown' }), null);
  assert.equal(calibrationFromNifti({ ...meta, voxelToWorld: [2,1,0,0, 0,3,0,0, 0,0,4,0] }), null);
  assert.deepEqual(calibrationFromNifti({ ...meta, voxelToWorld: [] }), { pixelWidth: 2, pixelHeight: 3, pixelDepth: 4, unit: 'mm', origin: 'nifti' });
  console.log('NIfTI calibration: orthogonal affine, shear, unknown units and spacing fallback passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
