export interface NavigationControl {
  readonly key: string;
  readonly label: string;
  /** The axis letter of the file, where `label` is a word for it. */
  readonly letter?: string;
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
  /** The axis that plays as a film, and its speed in planes per second. */
  playing: string | null;
  rate: number;
  rates: readonly number[];
  play: (key: string) => void;
  setRate: (rate: number) => void;
  held: () => boolean;
  hold: () => void;
}
