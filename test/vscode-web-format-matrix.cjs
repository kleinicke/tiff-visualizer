'use strict';

// The website format matrix inside VS Code for the Web (Chromium, headless):
// the browser extension bundle opens each file from the mounted repository.
//   npm run compile:quick && npm run test:vscode-web:formats
//   FORMAT_FILTER=volumes opens only the files whose path contains it (and the Zarr folders).
const path = require('node:path');
const { buildSync } = require('esbuild');
const { runTests } = require('@vscode/test-web');

const root = path.join(__dirname, '..');
// test-web serves the suite from the extension directory. The fixtures stay
// in the workspace, including when CI opens an extracted VSIX.
const extensionDevelopmentPath = process.env.FORMAT_MATRIX_EXTENSION_PATH || root;
const suite = path.join(extensionDevelopmentPath, 'out/web-test/format-matrix-suite.js');
buildSync({
	entryPoints: [path.join(__dirname, 'vscode-web/format-matrix-suite.js')],
	bundle: true, platform: 'browser', format: 'cjs', target: 'es2020',
	external: ['vscode'], define: { FORMAT_FILTER: JSON.stringify(process.env.FORMAT_FILTER ?? '') }, outfile: suite, logLevel: 'warning',
});

runTests({
	browserType: 'chromium',
	quality: 'stable',
	headless: true,
	extensionDevelopmentPath,
	extensionTestsPath: suite,
	folderPath: root,
	testRunnerDataDir: path.join(root, '.vscode-test/web'),
}).catch(error => {
	console.error(error);
	process.exitCode = 1;
});
