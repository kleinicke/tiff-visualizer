'use strict';

// The website format matrix inside VS Code for the Web (Chromium, headless):
// the browser extension bundle opens each file from the mounted repository.
//   npm run compile:quick && npm run test:vscode-web:formats
//   FORMAT_FILTER=volumes opens only the files whose path contains it (and the Zarr folders).
const path = require('node:path');
const { buildSync } = require('esbuild');
const { runTests } = require('@vscode/test-web');

const root = path.join(__dirname, '..');
const suite = path.join(root, 'out/web-test/format-matrix-suite.js');
buildSync({
	entryPoints: [path.join(__dirname, 'vscode-web/format-matrix-suite.js')],
	bundle: true, platform: 'browser', format: 'cjs', target: 'es2020',
	external: ['vscode'], define: { FORMAT_FILTER: JSON.stringify(process.env.FORMAT_FILTER ?? '') }, outfile: suite, logLevel: 'warning',
});

runTests({
	browserType: 'chromium',
	quality: 'stable',
	headless: true,
	extensionDevelopmentPath: root,
	extensionTestsPath: suite,
	folderPath: root,
	testRunnerDataDir: path.join(root, '.vscode-test/web'),
}).catch(error => {
	console.error(error);
	process.exitCode = 1;
});
