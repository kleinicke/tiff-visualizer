import { applyDisplayTransform, type DisplayTransform } from './icc-display.js';

const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_frame;
uniform sampler2D u_curves;
uniform mat3 u_matrix;
out vec4 outColor;
void main() {
	vec4 color = texelFetch(u_frame, ivec2(gl_FragCoord.xy), 0);
	ivec3 index = ivec3(color.rgb * 255.0 + 0.5);
	vec3 linear = u_matrix * vec3(
		texelFetch(u_curves, ivec2(index.r, 0), 0).r,
		texelFetch(u_curves, ivec2(index.g, 0), 0).g,
		texelFetch(u_curves, ivec2(index.b, 0), 0).b);
	linear = clamp(linear, 0.0, 1.0);
	vec3 encoded = mix(12.92 * linear, 1.055 * pow(linear, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, linear));
	outColor = vec4(encoded * color.a, color.a);
}`;

/**
 * Turns a canvas drawn in a document's own colours into sRGB: the GPU
 * compositors' frames, which `applyDisplayTransform` would have to read back.
 */
export class ProfileSurface {
	private canvas: HTMLCanvasElement | null = null;
	private gl: WebGL2RenderingContext | null = null;
	private program: WebGLProgram | null = null;
	private uploaded: DisplayTransform | null = null;

	/** `source` through `transform`, on a canvas that the next call reuses. */
	convert(source: HTMLCanvasElement | OffscreenCanvas, transform: DisplayTransform): HTMLCanvasElement {
		const gl = this.start();
		return gl && Math.max(source.width, source.height) <= gl.getParameter(gl.MAX_TEXTURE_SIZE)
			? this.draw(gl, source, transform)
			: convertOnCpu(source, transform);
	}

	private start(): WebGL2RenderingContext | null {
		if (this.gl && !this.gl.isContextLost()) { return this.gl; }
		this.canvas = document.createElement('canvas');
		const gl = this.gl = this.canvas.getContext('webgl2', { depth: false, stencil: false, antialias: false });
		this.uploaded = null;
		if (!gl) { return null; }
		const program = this.program = gl.createProgram()!;
		for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
			const shader = gl.createShader(type)!;
			gl.shaderSource(shader, code);
			gl.compileShader(shader);
			gl.attachShader(program, shader);
		}
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { return this.gl = null; }
		gl.useProgram(program);
		gl.bindVertexArray(gl.createVertexArray());
		for (const [unit, name] of ['u_frame', 'u_curves'].entries()) {
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
			gl.uniform1i(gl.getUniformLocation(program, name), unit);
		}
		return gl;
	}

	private draw(gl: WebGL2RenderingContext, source: HTMLCanvasElement | OffscreenCanvas, transform: DisplayTransform): HTMLCanvasElement {
		const canvas = this.canvas!;
		if (canvas.width !== source.width || canvas.height !== source.height) {
			canvas.width = source.width; canvas.height = source.height;
		}
		gl.viewport(0, 0, canvas.width, canvas.height);
		if (this.uploaded !== transform) {
			gl.activeTexture(gl.TEXTURE1);
			gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 256, 1, 0, gl.RGBA, gl.FLOAT, transform.curves);
			gl.uniformMatrix3fv(gl.getUniformLocation(this.program!, 'u_matrix'), false, transform.matrix);
			this.uploaded = transform;
		}
		gl.activeTexture(gl.TEXTURE0);
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		return canvas;
	}

	dispose(): void {
		this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
		this.canvas = this.gl = this.program = this.uploaded = null;
	}
}

function convertOnCpu(source: HTMLCanvasElement | OffscreenCanvas, transform: DisplayTransform): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.width = source.width; canvas.height = source.height;
	const context = canvas.getContext('2d', { willReadFrequently: true })!;
	context.drawImage(source, 0, 0);
	const image = context.getImageData(0, 0, canvas.width, canvas.height);
	applyDisplayTransform(image.data, transform);
	context.putImageData(image, 0, 0);
	return canvas;
}
