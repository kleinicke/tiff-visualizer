import type { RememberedLayout } from './raw-layout';
import type { DisplaySettings } from './display-settings';

export type DebayerAlgorithm = 'nearest' | 'bilinear' | 'malvar';
export type DebayerView = 'rgb' | 'r' | 'g' | 'b' | 'i' | 'mosaic';

export interface DebayerSettings {
    enabled: boolean;
    pattern: string;
    algorithm: DebayerAlgorithm;
    offsetX: number;
    offsetY: number;
    view: DebayerView;
    autoWb: boolean;
    gainR: number;
    gainG: number;
    gainB: number;
    /** Sensor black level in raw units; 0 with whiteLevel 0 disables levelling. */
    blackLevel: number;
    whiteLevel: number;
}

/** User defaults for the Channels panel (`tiffVisualizer.channels.*`). */
export interface ChannelDefaults {
    /** Open images whose channels come from OME/ImageJ metadata in composite mode. */
    autoComposite?: boolean;
    /** Open the Channels panel for images whose channels come from OME/ImageJ metadata. */
    autoOpenPanel?: boolean;
    /** Tint by channel name, matched case-insensitively, e.g. { "DAPI": "#3399ff" }. */
    colorsByName?: Record<string, string>;
    /** Tint by 1-based channel number, as the panel labels them, e.g. { "1": "#00ff00" }. */
    colorsByNumber?: Record<string, string>;
    /** Named channel groups; members are channel names or 1-based numbers. Validated by the viewer. */
    groups?: Record<string, unknown>;
}

/** The color switches of the context menu, both off by default (light-view.ts). */
export interface ColorSwitches {
  /** PQ and HLG pictures are drawn by the light they stand for. */
  interpretHdr: boolean;
  /** EXR files in other primaries are drawn as sRGB. */
  convertPrimaries: boolean;
}

export interface ImageSettings extends Partial<DisplaySettings> {
  nanColor?: string;
  displayColormap?: string;
  debayer?: DebayerSettings;
  colorPickerShowModified?: boolean;
  /** Session-wide barcode scanning of each shown image, owned by the host. */
  scanBarcodes?: boolean;
  /** Session-wide idle scale bar visibility, owned by the extension host. */
  showScaleBar?: boolean;
  /** `tiffVisualizer.scaleBar.anchorToImage`: the scale bar starts at the bottom of the image and a moved bar stays at its place in the image. */
  scaleBarAnchorToImage?: boolean;
  /** Session-wide letters for the patient's sides at the edges of medical slices, owned by the host; shown unless false. */
  showPatientSides?: boolean;
  /** Session-wide intensity color bar visibility, owned by the host. */
  showColorBar?: boolean;
  gpuAcceleration?: boolean;
  navigationShortcuts?: Record<string, string[]>;
  /** Wheel zooms about the cursor without a modifier key, and dragging the image pans it. */
  scrollToZoom?: boolean;
  /** NetCDF maps stored from the south up are drawn with north at the top, and sideways ones upright; false keeps the stored order. */
  netcdfNorthUp?: boolean;
  /** Auto mode keeps the display range from one plane of a file or series to the next. */
  keepPlaneRange?: boolean;
  /** The color switches as this session last set them; a page starts with them and reports its changes. */
  colorSwitches?: ColorSwitches;
  /** How files without a header were described before, the newest first. */
  rawLayouts?: RememberedLayout[];
  /** Fit enlarges images smaller than the view; false keeps them at their natural size. */
  fitUpscale?: boolean;
  channelDefaults?: ChannelDefaults;
  /** `tiffVisualizer.cells.autoOpenPanel`: when the Cells panel opens by itself. */
  cellsAutoOpenPanel?: 'auto' | 'always' | 'never';
  /** `tiffVisualizer.cells.cellIdCol`: other names for the cell id column of cell tables. */
  cellIdCols?: string[];
  plyVisualizerInstalled?: boolean;
  /** The host can decode HEIC with a tool of its operating system (see system-decode.ts). */
  systemImageDecoder?: boolean;
  /** Whether this host answers `remoteRangeRequest`. */
  remoteRangeHost?: boolean;
  resourceUri?: string;
  src?: string;
	/** Original HTTP(S) TIFF URL; activates the range-backed byte source. */
	remoteTiffUrl?: string;
	/** Content-derived registry hint; overrides a missing or misleading suffix. */
	formatHint?: string;
	rangedNpy?: boolean;
	/** Byte size of the opened file when the host knows it; 0 lets the error view say the file is empty. */
	sourceSize?: number;
  loadStartTime?: number;
  surfaceMode?: 'editor' | 'layers';
  extensionVersion?: string;
  vscodeVersion?: string;
}

