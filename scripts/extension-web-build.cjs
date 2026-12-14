// Shared by the production build and the web-extension compatibility test.
module.exports = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'out/extension.web.js',
  platform: 'browser',
  target: 'es2020',
  external: ['vscode'],
  alias: { path: 'path-browserify' },
  // Removes the guarded Node filesystem fast path; webviews fetch source bytes.
  define: { process: 'undefined' },
  // VS Code for the Web downloads this on every session that activates the
  // extension: full minification is 74 -> 55 KB gzipped. Names are kept so
  // stack traces and any class-name checks read as in source.
  minify: true,
  keepNames: true,
  sourcemap: true,
  // VS Code's worker host loads CommonJS and calls its exported activate().
  format: 'cjs',
};
