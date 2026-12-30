import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function extensions(pkg) {
  // The Xenium editor relies on a directory of companion files and has its own entry point.
  const preview = pkg.contributes.customEditors.find(editor => editor.viewType === 'tiffVisualizer.previewEditor');
  if (!preview) throw new Error('Image preview editor missing from package.json');
  return [...new Set(preview.selector.flatMap(({ filenamePattern: p }) => {
    if (!/^\*\.(?:\{[\w,]+\}|\w+(?:\.\w+)*)$/.test(p)) throw new Error(`Unsupported selector ${p}`);
    return p.slice(2).replace(/[{}]/g, '').toLowerCase().split(',');
  }))].sort();
}
/** Shared suffixes offered by the Explorer command, including detected formats. */
function onRequest(pkg, image) {
  const menu = pkg.contributes.menus['visualizer.submenu'];
  const alternatives = (command, key) => {
    const pattern = new RegExp(`${key} =~ /[^(]*\\(([\\w|]+)`).exec(menu.find(item => item.command === command && item.when.includes(key))?.when);
    if (!pattern) throw new Error(`Explorer entry of ${command} not understood`);
    return pattern[1].split('|').filter(Boolean);
  };
  return [...new Set([...alternatives('tiffVisualizer.openImageFile', 'resourceExtname'), ...alternatives('tiffVisualizer.openRawFile', 'resourceExtname')])]
    .filter(suffix => !image.includes(suffix)).sort();
}
const pkg = JSON.parse(await readFile(path.join(root, '../package.json'), 'utf8'));
// The IDE has a content detector for DPT. A file type registration by
// suffix alone would claim spectroscopy tables and WPS templates too.
const image = extensions(pkg).filter(ext => ext !== 'dpt');
const requested = onRequest(pkg, image);
const data = `image=${image.join(',')}\nonRequest=${requested.join(',')}\n`;
const target = path.join(root, 'src/main/resources/formats.properties');
const xmlPath = path.join(root, 'src/main/resources/META-INF/plugin.xml');
let xml = await readFile(xmlPath, 'utf8');
// Common IDE types retain their identity and original editor. Our provider still accepts them.
const native = new Set(['png','jpeg','jpg','bmp','ico','webp','avif','tif','tiff']);
const patterns = image.filter(e => e.includes('.')).map(e => '*.' + e).join(';');
const registrations = `<!-- generated file types -->\n    <fileType name="Scientific Image" implementationClass="de.kleinicke.visualizer.ScientificImageFileType" fieldName="INSTANCE" extensions="${image.filter(e => !native.has(e) && !e.includes('.')).join(';')}" patterns="${patterns}"/>\n    <!-- end generated file types -->`;
xml = xml.replace(/<!-- generated file types -->[\s\S]*?<!-- end generated file types -->/, registrations);
const manifest = JSON.stringify({image, onRequest: requested}, null, 2) + '\n';
for (const [file, value] of [[target, data], [xmlPath, xml], [path.join(root,'formats.json'), manifest]]) {
  if (process.argv.includes('--check')) {
    if (await readFile(file,'utf8') !== value) throw new Error(`Stale format registration: ${file}`);
  } else await writeFile(file, value);
}
console.log(`Registered ${image.length} image suffixes, ${requested.length} on request.`);
