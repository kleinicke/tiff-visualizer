/**
 * Switches of the right-click menu for how a picture reaches the screen. The
 * readouts, ranges and exports of samples keep the stored values. A switch
 * stays as it was set for the next files.
 */
import { DEFAULT_VIEW_SWITCHES, type ViewSwitches } from '../../shared/viewer-settings.js';

/** The switches as they are set now; what a file opens with. */
export const shownWith: ViewSwitches = { ...DEFAULT_VIEW_SWITCHES };

/** One of the switches, as the open image offers it. */
export interface ViewSwitch {
	name: keyof ViewSwitches;
	label: string;
	on: boolean;
	/** The file has to be read again to show the change. */
	reloads?: boolean;
	/** Resolves to false when the picture cannot be shown that way. */
	set(on: boolean): Promise<boolean>;
}
