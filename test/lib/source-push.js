'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function loadSourcePush(disk = fs) {
	const file = path.join(__dirname, '../..', 'src/imagePreview/source-push.ts');
	const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
	}).outputText;
	const loaded = { exports: {} };
	const requireShim = request => (request === 'vscode' ? {} : request === 'fs' ? disk : require(request));
	new Function('exports', 'require', 'module', '__filename', '__dirname', output)(
		loaded.exports, requireShim, loaded, file, path.resolve(__dirname, '../../out'),
	);
	return loaded.exports;
}

module.exports = { loadSourcePush };
