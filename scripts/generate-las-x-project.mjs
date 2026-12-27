#!/usr/bin/env node
/**
 * Regenerate test-samples/scientific/las-x-project: a small Leica LAS X
 * project with an image in a LOF file, one in TIFF files in a collection of
 * its own, and one whose LOF file is missing.
 *
 *   node scripts/generate-las-x-project.mjs
 *
 * The sample at (x, y) of channel c in slice z is `sample(c, z, x, y)`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'test-samples', 'scientific', 'las-x-project');
const sample = (c, z, x, y) => 1000 * c + 100 * z + 2 * y + x;
const utf16 = text => Buffer.from(text, 'utf16le');

function samples(c, z, width, height, bytes) {
	const out = Buffer.alloc(width * height * bytes);
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		const at = (y * width + x) * bytes;
		if (bytes === 2) { out.writeUInt16LE(sample(c, z, x, y), at); } else { out[at] = sample(c, z, x, y) & 255; }
	}
	return out;
}

function header(text) {
	const head = Buffer.alloc(13);
	head.writeUInt32LE(0x70, 0);
	head.writeUInt32LE(5 + 2 * text.length, 4);
	head[8] = 0x2a;
	head.writeUInt32LE(text.length, 9);
	return Buffer.concat([head, utf16(text)]);
}

function objectFile(pixels, xml) {
	const block = Buffer.alloc(19);
	block[0] = block[5] = block[10] = 0x2a;
	block.writeUInt32LE(2, 1);
	block.writeBigUInt64LE(BigInt(pixels.length), 11);
	return Buffer.concat([header('LMS_Object_File'), block, pixels, header(xml)]);
}

function grayTiff(pixels, width, height) {
	const tags = [[256, 3, width], [257, 3, height], [258, 3, 8], [259, 3, 1], [262, 3, 1], [273, 4, 122], [277, 3, 1], [278, 3, height], [279, 4, pixels.length]];
	const head = Buffer.alloc(122);
	head.write('II*\0', 'latin1');
	head.writeUInt32LE(8, 4);
	head.writeUInt16LE(tags.length, 8);
	tags.forEach(([tag, type, value], index) => {
		const at = 10 + 12 * index;
		head.writeUInt16LE(tag, at);
		head.writeUInt16LE(type, at + 2);
		head.writeUInt32LE(1, at + 4);
		head.writeUInt32LE(value, at + 8);
	});
	return Buffer.concat([head, pixels]);
}

const document = (name, body) => `<?xml version="1.0" encoding="utf-8"?>
<LMSDataContainerHeader Version="2"><Element Name="${name}" UniqueID="00000000-0000-0000-0000-${Buffer.from(name.padEnd(6)).toString('hex').slice(0, 12)}">${body}</Element></LMSDataContainerHeader>`;
const references = files => `<Children>${files.map(file => `<Reference File="${file}" UUID=""/>`).join('')}</Children>`;
const image = ({ width, height, slices = 1, bytes, dyes, channelStep }) => {
	const row = width * bytes, plane = row * height;
	const dimension = (id, size, step, length) => `<DimensionDescription DimID="${id}" NumberOfElements="${size}" Origin="0" Length="${length}" Unit="m" BitInc="0" BytesInc="${step}"/>`;
	return `<Data><Image><ImageDescription><Channels>${dyes.map(([lut, dye], c) =>
		`<ChannelDescription DataType="0" ChannelTag="0" Resolution="${bytes * 8}" NameOfMeasuredQuantity="" Min="0" Max="1" Unit="" LUTName="${lut}" IsLUTInverted="0" BytesInc="${c * channelStep}" BitInc="0"><ChannelProperty><Key>DyeName</Key><Value>${dye}</Value></ChannelProperty></ChannelDescription>`).join('')}</Channels><Dimensions>${
		dimension(1, width, bytes, 1e-6 * (width - 1))}${dimension(2, height, row, 1e-6 * (height - 1))}${
		slices > 1 ? dimension(3, slices, plane * dyes.length, 2e-6 * (slices - 1)) : ''}</Dimensions></ImageDescription></Image></Data>`;
};
const memory = (size, blocks) => `<Memory Size="${size}" MemoryBlockID="MemBlock_1">${blocks.map(([file, offset, length]) =>
	`<Frame File="${file}" Offset="${offset}" Size="${length}" UUID=""/>`).join('')}</Memory>`;

function write(name, content) {
	const target = path.join(root, name);
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileSync(target, content);
}

const stack = { width: 24, height: 16, slices: 3, bytes: 2, dyes: [['Blue', 'DAPI'], ['Green', 'GFP']], channelStep: 24 * 16 * 2 };
const stackPixels = Buffer.concat([0, 1, 2].flatMap(z => [0, 1].map(c => samples(c, z, stack.width, stack.height, 2))));
const tiles = { width: 20, height: 12, bytes: 1, dyes: [['Red', 'Cy3'], ['Gray', 'BF']], channelStep: 240 };

write('project.xlef', document('project', `<Data><Experiment/></Data>${references(['.\\Metadata\\Stack%201.xlif', '.\\Cells%20A\\Cells%20A.xlcf', '.\\Metadata\\Lost.xlif'])}`));
write('Metadata/Stack 1.xlif', document('Stack 1', image(stack) + memory(stackPixels.length, [['..\\Stack%201.lof', 0, stackPixels.length]])));
write('Metadata/Lost.xlif', document('Lost', image(stack) + memory(stackPixels.length, [['..\\Lost.lof', 0, stackPixels.length]])));
write('Stack 1.lof', objectFile(stackPixels, document('Stack 1', image(stack) + memory(stackPixels.length, []))));
write('Cells A/Cells A.xlcf', document('Cells A', `<Data><Collection/></Data>${references(['Tiles.xlif'])}`));
write('Cells A/Tiles.xlif', document('Tiles', image(tiles) + memory(480, [['Tiles_ch00.tif', 0, 240], ['Tiles_ch01.tif', 240, 240]])));
for (const c of [0, 1]) { write(`Cells A/Tiles_ch0${c}.tif`, grayTiff(samples(c, 0, tiles.width, tiles.height, 1), tiles.width, tiles.height)); }
