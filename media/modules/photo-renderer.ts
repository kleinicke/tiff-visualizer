/**
 * Draws a camera's sensor values on the graphics card: the mosaic is uploaded
 * once as stored, two bytes per pixel, and every setting changes only the
 * shader's inputs. The arithmetic is that of `develop_rows` and the
 * interpolations in crates/image-decoders/src/demosaic.rs; change both together.
 */
import { getPatternGrid } from './debayer.js';
import { PerfTrace } from './perf-trace.js';
import type { Development, Mosaic } from './photo-develop.js';
import { WebGL2FloatRenderer } from './webgl2-float-renderer.js';

const ALGORITHMS = { mosaic: 0, nearest: 1, bilinear: 2, malvar: 3 };

const VERTEX = `#version 300 es
in vec2 a_position;
in vec2 a_texCoord;
out vec2 v_texCoord;
void main() {
	v_texCoord = a_texCoord;
	gl_Position = vec4(a_position, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
uniform usampler2D u_mosaic;
uniform usampler2D u_table;
uniform sampler2D u_colormap;
uniform bool u_useColormap;
uniform int u_algorithm;
uniform int u_period;
uniform int u_channels;
// The filter over each site of one period, row by row: 0 red, 1 green, 2 blue, 3 any other.
uniform int u_grid[36];
uniform ivec2 u_offset;
uniform float u_black;
uniform float u_scale;
uniform vec4 u_gains;
uniform vec4 u_red;
uniform vec4 u_green;
uniform vec4 u_blue;
uniform ivec2 u_size;
in vec2 v_texCoord;
out vec4 outColor;

int site(ivec2 p) {
	ivec2 q = (p + u_offset) % u_period;
	return u_grid[q.y * u_period + q.x];
}
float value(ivec2 p) {
	return (float(texelFetch(u_mosaic, p, 0).r) - u_black) * u_scale;
}
float balanced(ivec2 p) {
	return value(p) * u_gains[site(p)];
}
// The border is mirrored, and each value keeps the balance of its own site.
float near(ivec2 p) {
	ivec2 last = u_size - 1;
	p = abs(p);
	p = clamp(last - abs(last - p), ivec2(0), last);
	return balanced(p);
}
vec4 malvar(ivec2 p) {
	float centre = balanced(p);
	float left = near(p + ivec2(-1, 0)), right = near(p + ivec2(1, 0));
	float up = near(p + ivec2(0, -1)), down = near(p + ivec2(0, 1));
	float diagonal = near(p + ivec2(-1, -1)) + near(p + ivec2(1, -1)) + near(p + ivec2(-1, 1)) + near(p + ivec2(1, 1));
	float farH = near(p + ivec2(-2, 0)) + near(p + ivec2(2, 0));
	float farV = near(p + ivec2(0, -2)) + near(p + ivec2(0, 2));
	int own = site(p);
	if (own == 1) {
		float along = (5.0 * centre + 4.0 * (left + right) - diagonal - farH + 0.5 * farV) / 8.0;
		float across = (5.0 * centre + 4.0 * (up + down) - diagonal - farV + 0.5 * farH) / 8.0;
		bool redLeft = site(ivec2((p.x + u_size.x - 1) % u_size.x, p.y)) == 0;
		return redLeft ? vec4(along, centre, across, 0.0) : vec4(across, centre, along, 0.0);
	}
	float green = (4.0 * centre + 2.0 * (left + right + up + down) - farH - farV) / 8.0;
	float opposite = (6.0 * centre + 2.0 * diagonal - 1.5 * (farH + farV)) / 8.0;
	return own == 0 ? vec4(centre, green, opposite, 0.0) : vec4(opposite, green, centre, 0.0);
}
// Weighted means, or the closest site, of each colour around a pixel.
vec4 around(ivec2 p) {
	int radius = u_period / 2;
	float own = balanced(p);
	vec4 sum = vec4(0.0), weight = vec4(0.0), closest = vec4(own);
	ivec4 distance = ivec4(1000);
	for (int dy = -radius; dy <= radius; dy++) {
		for (int dx = -radius; dx <= radius; dx++) {
			ivec2 q = p + ivec2(dx, dy);
			if (q.x < 0 || q.y < 0 || q.x >= u_size.x || q.y >= u_size.y) { continue; }
			int c = site(q);
			float v = balanced(q);
			float w = float((radius + 1 - abs(dx)) * (radius + 1 - abs(dy)));
			sum[c] += w * v;
			weight[c] += w;
			int d = abs(dx) + abs(dy);
			if (d < distance[c]) { distance[c] = d; closest[c] = v; }
		}
	}
	vec4 color = closest;
	if (u_algorithm != 1) {
		for (int c = 0; c < 4; c++) { color[c] = weight[c] > 0.0 ? sum[c] / weight[c] : own; }
	}
	color[site(p)] = own;
	return color;
}
float shown(float linear) {
	int k = int(clamp(linear, 0.0, 1.0) * 65535.0 + 0.5);
	return float(texelFetch(u_table, ivec2(k & 255, k >> 8), 0).r) / 255.0;
}
void main() {
	ivec2 p = clamp(ivec2(floor(v_texCoord * vec2(u_size))), ivec2(0), u_size - 1);
	if (u_algorithm == 0) {
		outColor = vec4(vec3(shown(value(p) * u_red.r)), 1.0);
	} else {
		vec4 color = clamp(u_algorithm == 3 && u_period == 2 && u_channels == 3 ? malvar(p) : around(p), 0.0, 1.0);
		outColor = vec4(shown(dot(u_red, color)), shown(dot(u_green, color)), shown(dot(u_blue, color)), 1.0);
	}
	if (u_useColormap) { outColor.rgb = texelFetch(u_colormap, ivec2(int(outColor.r * 255.0 + 0.5), 0), 0).rgb; }
}`;

export class PhotoRenderer extends WebGL2FloatRenderer {
	private how: Development | null = null;

	/** False when there is no usable graphics card; draw with `developOnCpu` then. */
	develop(canvas: HTMLCanvasElement, { data, width, height }: Mosaic, how: Development, settings: any): boolean {
		// Single-channel samples without debayering: what this renderer uploads.
		const params = { data, width, height, channels: 1, isFloat: false, settings: { ...settings, displayColormap: how.colormap, debayer: undefined } };
		if (!this.canRender(params)) { return false; }
		this.how = how;
		return this.render(canvas, { ...params, min: 0, max: 65535, typeMax: 65535, nanColor: { r: 0, g: 0, b: 0 }, exactColorTable: { color: how.table, bits: 16 } });
	}

	_createProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
		return this._linkProgram(gl, VERTEX, FRAGMENT);
	}

	_draw(): void {
		const gl = this.gl!;
		const program = this.program!;
		const how = this.how!;
		const at = (name: string) => gl.getUniformLocation(program, name);
		const { grid, period, channels } = getPatternGrid(how.pattern);
		const phase = (offset: number) => ((offset % period) + period) % period;
		gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
		gl.useProgram(program);
		gl.bindVertexArray(this.vao);
		[this.texture, this.tableTexture, this.colormapTexture].forEach((texture, unit) => {
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.uniform1i(at(['u_mosaic', 'u_table', 'u_colormap'][unit]), unit);
		});
		gl.uniform1i(at('u_useColormap'), this.colormapName !== 'none' ? 1 : 0);
		gl.uniform1i(at('u_algorithm'), ALGORITHMS[how.algorithm]);
		gl.uniform1i(at('u_period'), period);
		gl.uniform1i(at('u_channels'), channels);
		gl.uniform1iv(at('u_grid'), Int32Array.from({ length: 36 }, (_, site) => grid[site] ?? 0));
		gl.uniform2i(at('u_offset'), phase(how.offsetX), phase(how.offsetY));
		gl.uniform1f(at('u_black'), how.black);
		gl.uniform1f(at('u_scale'), 1 / (how.white - how.black));
		gl.uniform4f(at('u_gains'), ...how.gains, 1);
		gl.uniform4fv(at('u_red'), how.matrix.subarray(0, 4));
		gl.uniform4fv(at('u_green'), how.matrix.subarray(4, 8));
		gl.uniform4fv(at('u_blue'), how.matrix.subarray(8, 12));
		gl.uniform2i(at('u_size'), this.textureWidth, this.textureHeight);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		this._noteDrawn(gl.canvas as HTMLCanvasElement);
		gl.flush();
		PerfTrace.mark('develop-webgl');
	}
}
