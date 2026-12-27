import { dicomFrameSeries, omeSeries, positionOfPage, withPlaneSources, type DatasetManifest, type ViewerDatasetPlane } from '../shared/dataset';

export { findDatasetPlane, positionOfFrame } from '../shared/dataset';

export interface BrowserDatasetFile {
  name: string;
  url: string;
}

export type BrowserDatasetManifest = DatasetManifest<ViewerDatasetPlane>;

export function createDicomFrameDataset(file: BrowserDatasetFile, frameCount: unknown, frameLabels?: unknown, frameLayout?: unknown): BrowserDatasetManifest | null {
  const series = dicomFrameSeries(file.name, frameCount, frameLabels, frameLayout);
  return series && withPlaneSources({ id: `dicom-frames-${file.name}`, kind: 'dicom', label: file.name, series }, () => file.url);
}

/** The files the user selected are matched by name; the page has no folder to look in. */
export function createOmeDataset(
  description: any,
  selectedFiles: BrowserDatasetFile[],
  currentFile: BrowserDatasetFile | undefined,
): { manifest: BrowserDatasetManifest; seriesIndex: number; coordinates: Record<string, number> } | null {
  if (!description || !Array.isArray(description.series)) return null;
  const urls = new Map(selectedFiles.map(file => [file.name, file.url]));
  if (currentFile && !urls.has(currentFile.name)) urls.set(currentFile.name, currentFile.url);
  const series = omeSeries(description.series, plane => {
    const name = String(plane.fileName || currentFile?.name || '').replace(/\\/g, '/').split('/').pop() || '';
    return urls.has(name) ? name : undefined;
  });
  if (series.length === 0) return null;
  return {
    manifest: withPlaneSources({
      id: `ome-${description.uuid || currentFile?.name || 'dataset'}`,
      kind: 'ome-tiff',
      label: String(description.imageName || currentFile?.name || 'OME dataset'),
      series,
    }, name => urls.get(name)!),
    ...positionOfPage(series, currentFile?.name, description.currentPageIndex),
  };
}
