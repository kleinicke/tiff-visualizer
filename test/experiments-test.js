// Design experiments: the registry, the VS Code settings and the query string agree,
// and every switch is off unless something turns it on.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { buildSync } = require('esbuild');

function load(file) {
	const result = buildSync({ entryPoints: [file], bundle: true, platform: 'node', format: 'cjs', write: false });
	const loaded = { exports: {} };
	new Function('module', 'exports', 'require', result.outputFiles[0].text)(loaded, loaded.exports, require);
	return loaded.exports;
}

const { EXPERIMENTS, experimentsFromQuery, normalizeExperiments, experimentsForHost } = load('shared/experiments.ts');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const properties = pkg.contributes.configuration.properties;

const settingKeys = Object.keys(properties).filter(key => key.startsWith('tiffVisualizer.experiments.')).map(key => key.slice('tiffVisualizer.experiments.'.length));
const vscodeKeys = EXPERIMENTS.filter(experiment => experiment.hosts.includes('vscode')).map(experiment => experiment.key);
assert.deepEqual(settingKeys.sort(), vscodeKeys.slice().sort(), 'every VS Code experiment has a setting, and no setting lacks an experiment');
for (const key of settingKeys) {
	const property = properties[`tiffVisualizer.experiments.${key}`];
	assert.equal(property.type, 'boolean', `${key} is a switch`);
	assert.equal(property.default, false, `${key} is off by default, so nothing changes until it is turned on`);
}
assert.equal(new Set(EXPERIMENTS.map(experiment => experiment.key)).size, EXPERIMENTS.length, 'keys are unique');

assert.deepEqual(experimentsFromQuery(''), {}, 'no query, no experiments');
assert.deepEqual(experimentsFromQuery('?experiments=panelTiling,nonsense'), { panelTiling: true }, 'unknown names are ignored');
assert.equal(Object.keys(experimentsFromQuery('?experiments=all')).length, EXPERIMENTS.length, 'all turns every switch on');
assert.deepEqual(normalizeExperiments({ panelTiling: true, walkthrough: false, other: true, shortcutHints: 'yes' }), { panelTiling: true }, 'only known keys that are exactly true survive');
assert.deepEqual(normalizeExperiments(null), {});
assert.ok(experimentsForHost('web').every(experiment => experiment.hosts.includes('web')));

const walkthrough = pkg.contributes.walkthroughs.find(entry => entry.id === 'tiffVisualizer.getStarted');
assert.equal(walkthrough.when, 'config.tiffVisualizer.experiments.walkthrough', 'the walkthrough appears only with its switch on');
for (const step of walkthrough.steps) assert.ok(fs.existsSync(step.media.markdown), `${step.media.markdown} ships`);

console.log('experiments: registry, settings and walkthrough agree');
