// esbuild splits each combination of consumers into its own file. In VS Code
// every file goes through the webview resource bridge. Join just the modules
// that the viewer imports unconditionally. Processor families stay lazy.
const { build } = require('esbuild');
const { unlink, writeFile } = require('node:fs/promises');
const path = require('node:path');
const specifier = (from, to) => './' + path.relative(from, to).split(path.sep).join('/');

async function bundleStartup(outputs, map, media) {
  if (!map[''] || map[''].length < 2) return;
  const dir = path.join(media, 'chunks');
  const shared = new Map(map[''].map((name, i) => [path.resolve(media, name), i]));
  const modules = new Map(Object.entries(outputs).filter(([f]) => f.endsWith('.js'))
    .map(([f, mod]) => [path.resolve(f), mod]));
  // A chunk that is itself a lazy entry needs a stable URL of its own.
  // Leave the original graph intact if a future build shares such a target.
  for (const file of shared.keys()) {
    if (path.dirname(file) !== dir || !file.endsWith('.js') || modules.get(file)?.entryPoint) return;
  }
  for (const output of modules.values()) {
    if (output.imports.some(edge =>
      edge.kind === 'dynamic-import' && shared.has(path.resolve(edge.path)))) return;
  }
  const options = { bundle: true, format: 'esm', target: 'es2020', sourcemap: true,
    minify: true, write: false, metafile: true };

  // Generate named re-exports in import order to retain live bindings. Exports
  // with the same minified name in different chunks need distinct names.
  function forward(file, target, reverse) {
    const names = modules.get(file).exports.map(name => {
      const unique = 'm' + shared.get(file) + '_' + name;
      return reverse ? unique + ' as ' + name : name + ' as ' + unique;
    });
    const statement = names.length ? 'export {' + names.join(',') + '} from ' : 'import ';
    return statement + JSON.stringify(target) + ';';
  }
  const contents = [...shared.keys()].map(file => forward(file, specifier(dir, file), false)).join('\n');

  const core = await build({
    ...options,
    outdir: dir, entryNames: 'startup-[hash]',
    stdin: { contents, resolveDir: dir, sourcefile: 'startup.js' },
    plugins: [{ name: 'keep-lazy-imports', setup(api) {
      api.onResolve({ filter: /.*/ }, args => {
        if (args.kind === 'dynamic-import') return { path: args.path, external: true };
      });
    } }],
  });
  // No format-specific code may have become part of startup.
  const inputs = new Set(Object.keys(core.metafile.inputs).map(f => path.resolve(f)));
  inputs.delete(path.join(dir, 'startup.js'));
  if (inputs.size !== shared.size || [...inputs].some(f => !shared.has(f))) {
    throw new Error('Unexpected viewer startup dependencies');
  }
  const startup = core.outputFiles.find(file => file.path.endsWith('.js')).path;
  const needsStartup = ([file, output]) => !shared.has(file) && output.imports.some(
    link => link.kind === 'import-statement' && shared.has(path.resolve(link.path))
  );

  // Let esbuild replace references and regenerate source maps. Keep every
  // other edge external, including imports of format-specific decoders.
  const rewritten = await build({
    ...options,
    entryPoints: [...modules].filter(needsStartup).map(([file]) => file),
    outbase: media, outdir: media, allowOverwrite: true,
    plugins: [{ name: 'redirect-startup', setup(api) {
      api.onResolve({ filter: /.*/ }, args => {
        if (args.kind === 'entry-point') return;
        const file = path.resolve(args.resolveDir, args.path);
        if (args.namespace === 'file' && args.kind === 'import-statement' && shared.has(file)) {
          const ref = specifier(path.dirname(args.importer), startup);
          return { path: ref + '/' + shared.get(file), namespace: 'startup',
            pluginData: forward(file, ref, true) };
        }
        return { path: args.path, external: true };
      });
      api.onLoad({ filter: /.*/, namespace: 'startup' }, args => ({ contents: args.pluginData }));
    } }],
  });

  for (const file of [...core.outputFiles, ...rewritten.outputFiles]) {
    await writeFile(file.path, file.contents);
  }
  for (const file of shared.keys()) {
    await unlink(file);
    await unlink(file + '.map');
  }
  const relative = specifier(media, startup).slice(2);
  for (const [key, list] of Object.entries(map)) {
    map[key] = [...new Set(list.map(file => shared.has(path.resolve(media, file)) ? relative : file))];
  }
}

module.exports = { bundleStartup };
