// Numbers typed into the extension's input boxes (normalization range, gamma,
// brightness, colormap conversion). parseFloat accepted "0,5" as 0 and
// "12px" as 12 without a word; the whole text must now be the number.
const assert = require('assert');
const { buildSync } = require('esbuild');

const bundle = buildSync({ entryPoints: ['src/imagePreview/userNumber.ts'], bundle: true, platform: 'node', format: 'cjs', write: false });
const loaded = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(loaded, loaded.exports, require);
const { parseUserNumber, userNumberError } = loaded.exports;

for (const [text, value] of [['0.5', 0.5], [' -2 ', -2], ['1e3', 1000], ['0,5', 0.5], ['-1,25', -1.25], [',5', 0.5], ['2,5e-3', 0.0025], ['+3', 3]]) {
	assert.strictEqual(parseUserNumber(text), value, text);
}
for (const text of ['', '  ', '12px', '1.234,5', '1,234,5', 'abc', 'Infinity', 'NaN', '1e400', '0x10x']) {
	assert.ok(Number.isNaN(parseUserNumber(text)), `${text} is not a number`);
}
assert.strictEqual(userNumberError('0,5'), null);
assert.match(userNumberError('0;5'), /valid number/);
assert.strictEqual(userNumberError('0', value => (value > 0 ? null : 'Gamma must be greater than 0.')), 'Gamma must be greater than 0.');
console.log('✅ User-typed numbers: decimal commas accepted, partial and non-finite text refused');
