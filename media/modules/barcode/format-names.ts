/** Tapirscan's format identifiers as people write them; others read as they are. */
const NAMES: Record<string, string> = {
	EAN13: 'EAN-13',
	EAN8: 'EAN-8',
	UPCA: 'UPC-A',
	UPCE: 'UPC-E',
	Code128: 'Code 128',
	Code39: 'Code 39',
	Code93: 'Code 93',
	DataBarExpanded: 'DataBar Expanded',
	DataBarLimited: 'DataBar Limited',
	QRCode: 'QR Code',
	MicroQRCode: 'Micro QR Code',
	DataMatrix: 'Data Matrix',
};

export function formatName(format: string): string {
	return NAMES[format] ?? format;
}
