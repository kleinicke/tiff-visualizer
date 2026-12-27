/**
 * Datasets: one image whose planes may live in several files or frames.
 *
 * Every host builds the same manifests from the same decoder reports, and only
 * differs in how it names and reads a file. That part stays with the host: it
 * passes resource names in, and adds the URL the viewer can fetch with
 * `withPlaneSources` when it sends the manifest.
 */
export interface DatasetAxis { key: string; label: string; size: number; valueLabels?: string[] }

export interface DatasetPlane {
  coordinates: Record<string, number>;
  resourceUri: string;
  format: 'dicom' | 'tiff';
  pageIndex?: number;
  frameIndex?: number;
}

export interface DatasetSeries<Plane = DatasetPlane> { id: string; label: string; axes: DatasetAxis[]; planes: Plane[] }

export interface DatasetManifest<Plane = DatasetPlane> {
  id: string;
  kind: 'dicom' | 'ome-tiff';
  label: string;
  series: DatasetSeries<Plane>[];
  initialSeriesIndex?: number;
  initialCoordinates?: Record<string, number>;
  /** Files of the folder that belong to the dataset but cannot be decoded. */
  skippedFiles?: number;
}

/** A plane as the viewer receives it, with a URL it can load. */
export interface ViewerDatasetPlane extends DatasetPlane { src: string }

export function withPlaneSources(manifest: DatasetManifest, sourceOf: (resourceUri: string) => string): DatasetManifest<ViewerDatasetPlane> {
  return {
    ...manifest,
    series: manifest.series.map(series => ({
      ...series,
      planes: series.planes.map(plane => ({ ...plane, src: sourceOf(plane.resourceUri) })),
    })),
  };
}

/**
 * What the frames of an enhanced DICOM file are, as its functional groups say:
 * the group (segment, stack or orientation), slice and repetition of each
 * stored frame. The decoder reports it only when the stored order is not
 * already one plain stack.
 */
export interface DicomFrameLayout {
  groups: string[];
  frames: [group: number, slice: number, repeat: number][];
  /** What tells repeated slices apart, such as time or b-value. */
  repeat?: string;
  repeatValues?: string[];
  /** Name of the slice axis, when it is none. */
  slice?: string;
}

function isFrameLayout(value: any, frames: number): value is DicomFrameLayout {
  return Array.isArray(value?.groups) && Array.isArray(value.frames) && value.frames.length === frames
    && value.frames.every((cell: unknown) => Array.isArray(cell) && cell.length === 3 && cell.every(n => Number.isInteger(n) && n >= 0))
    && value.frames.every((cell: number[]) => cell[0] < value.groups.length);
}

function frameLayoutSeries(resourceUri: string, layout: DicomFrameLayout): DatasetSeries[] {
  const groups = layout.groups.map((): DatasetPlane[] => []);
  layout.frames.forEach(([group, z, t], frameIndex) =>
    groups[group].push({ coordinates: { z, t }, resourceUri, format: 'dicom', frameIndex }));
  return groups.flatMap((planes, index): DatasetSeries[] => {
    if (planes.length === 0) return [];
    const size = (key: string) => 1 + planes.reduce((most, plane) => Math.max(most, plane.coordinates[key]), 0);
    const [slices, repeats] = [size('z'), size('t')];
    const axes: DatasetAxis[] = [];
    if (slices > 1 || repeats === 1) axes.push({ key: 'z', label: layout.slice || 'Slice', size: slices });
    if (repeats > 1) {
      const valueLabels = layout.repeatValues?.length === repeats ? layout.repeatValues : undefined;
      axes.push({ key: 't', label: layout.repeat || 'Repetition', size: repeats, valueLabels });
    }
    return [{ id: `dicom-frame-group-${index}`, label: layout.groups[index] || 'Multi-frame image', axes, planes }];
  });
}

/**
 * Series for a multi-frame DICOM object, or null for a single frame. Without
 * a layout, frames become one series per label when every frame has one and
 * they differ.
 */
export function dicomFrameSeries(resourceUri: string, frameCount: unknown, frameLabels?: unknown, frameLayout?: unknown): DatasetSeries[] | null {
  const frames = Math.trunc(Number(frameCount || 1));
  if (!(frames > 1)) return null;
  if (isFrameLayout(frameLayout, frames)) return frameLayoutSeries(resourceUri, frameLayout);
  const labels = Array.isArray(frameLabels) && frameLabels.length === frames
    ? frameLabels.map(value => String(value || '').trim())
    : [];
  const groups = new Map<string, number[]>();
  labels.forEach((label, frameIndex) => {
    const group = groups.get(label);
    if (group) group.push(frameIndex); else groups.set(label, [frameIndex]);
  });
  const series = (id: string, label: string, frameIndices: number[]): DatasetSeries => ({
    id,
    label,
    axes: [{ key: 'frame', label: 'Frame', size: frameIndices.length }],
    planes: frameIndices.map((frameIndex, frame) => ({ coordinates: { frame }, resourceUri, format: 'dicom', frameIndex })),
  });
  return groups.size > 1 && !groups.has('')
    ? [...groups].map(([label, frameIndices], index) => series(`dicom-frame-group-${index}`, label, frameIndices))
    : [series('dicom-multiframe', 'Multi-frame image', Array.from({ length: frames }, (_, frameIndex) => frameIndex))];
}

/**
 * Series from the OME metadata the decoder reported. `resourceOf` names the
 * file holding a plane, or returns undefined when the host cannot read it;
 * such planes, and series left without any, are dropped.
 */
export function omeSeries(descriptions: any[], resourceOf: (plane: any) => string | undefined): DatasetSeries[] {
  return descriptions.map((source, index): DatasetSeries => ({
    id: String(source.imageId || `Image:${index}`),
    label: String(source.imageName || `OME Image ${index + 1}`),
    axes: [
      { key: 'c', label: 'C', size: Math.max(1, Number(source.sizeC || 1)), valueLabels: Array.isArray(source.channelNames) ? source.channelNames : undefined },
      { key: 'z', label: 'Z', size: Math.max(1, Number(source.sizeZ || 1)) },
      { key: 't', label: 'T', size: Math.max(1, Number(source.sizeT || 1)) },
    ],
    planes: (source.planes || []).flatMap((plane: any): DatasetPlane[] => {
      const resourceUri = resourceOf(plane);
      return resourceUri === undefined ? [] : [{
        coordinates: { c: Number(plane.c || 0), z: Number(plane.z || 0), t: Number(plane.t || 0) },
        resourceUri,
        format: 'tiff',
        pageIndex: Number(plane.ifd || 0),
      }];
    }),
  })).filter(series => series.planes.length > 0);
}

/** Where a stored frame sits in `series`; the first plane when it is not listed. */
export function positionOfFrame(series: DatasetSeries[], frameIndex: number): { seriesIndex: number; coordinates: Record<string, number> } {
  return positionWhere(series, plane => (plane.frameIndex || 0) === frameIndex);
}

/** Where the open page sits in `series`; the first plane when it is not listed. */
export function positionOfPage(series: DatasetSeries[], resourceUri: string | undefined, page: unknown): { seriesIndex: number; coordinates: Record<string, number> } {
  const pageIndex = Number(page || 0);
  return positionWhere(series, plane => plane.resourceUri === resourceUri && plane.pageIndex === pageIndex);
}

function positionWhere(series: DatasetSeries[], isOpen: (plane: DatasetPlane) => boolean): { seriesIndex: number; coordinates: Record<string, number> } {
  const seriesIndex = Math.max(0, series.findIndex(entry => entry.planes.some(isOpen)));
  const plane = series[seriesIndex].planes.find(isOpen) || series[seriesIndex].planes[0];
  return { seriesIndex, coordinates: { ...plane.coordinates } };
}

export function planeAt<Plane extends DatasetPlane>(series: DatasetSeries<Plane>, coordinates: Record<string, number>): Plane | undefined {
  return series.planes.find(plane => series.axes.every(axis => Number(plane.coordinates[axis.key] || 0) === coordinates[axis.key]));
}

/** The plane at a requested position, with series and coordinates clamped to the dataset. */
export function findDatasetPlane<Plane extends DatasetPlane>(
  manifest: DatasetManifest<Plane>,
  requestedSeries: unknown,
  requested: unknown,
): { plane: Plane; series: DatasetSeries<Plane>; seriesIndex: number; coordinates: Record<string, number> } | null {
  if (!requested || typeof requested !== 'object') return null;
  const clamp = (value: unknown, size: number) => Math.max(0, Math.min(size - 1, Math.trunc(Number(value || 0))));
  const seriesIndex = clamp(requestedSeries, manifest.series.length);
  const series = manifest.series[seriesIndex];
  const coordinates: Record<string, number> = {};
  for (const axis of series.axes) coordinates[axis.key] = clamp((requested as Record<string, unknown>)[axis.key], axis.size);
  const plane = planeAt(series, coordinates);
  if (plane) return { plane, series, seriesIndex, coordinates };
  if (manifest.kind !== 'dicom') return null;
  // DICOM series need not be complete: one slice repeated, or a time point cut
  // short. Keep the leading axes (the slice first) and take the nearest rest.
  let candidates = series.planes;
  for (const axis of series.axes) {
    const distance = (entry: Plane) => Math.abs(Number(entry.coordinates[axis.key] || 0) - coordinates[axis.key]);
    const nearest = candidates.reduce((least, entry) => Math.min(least, distance(entry)), Infinity);
    candidates = candidates.filter(entry => distance(entry) === nearest);
  }
  const fallback = candidates[0];
  if (!fallback) return null;
  for (const axis of series.axes) coordinates[axis.key] = Number(fallback.coordinates[axis.key] || 0);
  return { plane: fallback, series, seriesIndex, coordinates };
}
