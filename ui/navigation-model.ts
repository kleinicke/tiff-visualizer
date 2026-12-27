export interface NavigationControl {
  readonly key: string;
  readonly label: string;
  readonly size: number;
  readonly value: number;
  readonly labels?: readonly string[];
  /** What the decoded position stands for, such as a date or a pressure. */
  readonly reading?: { readonly value: number; readonly text: string };
  /** False for a position without a plane; absent when every position has one. */
  readonly available?: (value: number) => boolean;
  readonly go: (value: number) => void;
}
export interface NavigationModel {
  title: string;
  controls: readonly NavigationControl[];
  hints: readonly string[];
  note: string;
  loading: boolean;
  resolution?: { preview: string; detail: string; description: string };
  ready: (node: HTMLDivElement) => void;
  toggle: () => void;
  held: () => boolean;
  hold: () => void;
}
