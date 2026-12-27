/**
 * Decodes a photo with a tool that belongs to the operating system, for
 * formats the viewer cannot decode itself (HEIC, whose HEVC data is
 * patent-licensed), and for camera raw photos as the computer would develop
 * them. Today that is `sips`, which every Mac has. The extension
 * host may run on another machine than the window; what counts is the host.
 */

const SIPS = '/usr/bin/sips';
const TIMEOUT_MS = 60_000;

/** False in the browser build of the extension and away from macOS. */
export function hasSystemImageDecoder(): boolean {
	return typeof process !== 'undefined' && !!process.versions?.node && process.platform === 'darwin';
}

function nodeModules() {
	// The browser build defines `process` away, so this guard drops the requires below.
	if (typeof process === 'undefined' || !process.versions?.node) { throw new Error('the extension host cannot start system tools'); }
	try {
		return {
			fs: require('fs') as typeof import('fs'),
			os: require('os') as typeof import('os'),
			path: require('path') as typeof import('path'),
			execFile: (require('child_process') as typeof import('child_process')).execFile,
		};
	} catch {
		throw new Error('the extension host cannot start system tools');
	}
}

/** `bytes` converted to PNG, which keeps the colour profile. */
export async function decodeWithSystem(bytes: Uint8Array, extension = ''): Promise<Uint8Array> {
	if (!hasSystemImageDecoder()) { throw new Error('this system has no image converter the viewer can use'); }
	const { fs, os, path, execFile } = nodeModules();
	const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'image-visualizer-'));
	try {
		const input = path.join(folder, `input.${/^[a-z0-9]{2,4}$/.test(extension) ? extension : 'heic'}`);
		const output = path.join(folder, 'output.png');
		await fs.promises.writeFile(input, bytes);
		await new Promise<void>((resolve, reject) => {
			execFile(SIPS, ['-s', 'format', 'png', input, '--out', output], { timeout: TIMEOUT_MS }, (error, _stdout, stderr) => {
				if (!error) { resolve(); return; }
				const reason = stderr.trim().split('\n').pop()?.split(folder).join('') || error.message;
				reject(new Error(error.killed ? 'sips took too long' : reason));
			});
		});
		// sips reports some failures only by writing nothing.
		return new Uint8Array(await fs.promises.readFile(output).catch(() => {
			throw new Error('sips could not convert this file');
		}));
	} finally {
		await fs.promises.rm(folder, { recursive: true, force: true });
	}
}
