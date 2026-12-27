import * as vscode from 'vscode';
import { Disposable } from './util/dispose';

export abstract class PreviewStatusBarEntry extends Disposable {
	private _showOwner: unknown | undefined;

	protected readonly entry: vscode.StatusBarItem;

	constructor(id: string, name: string, alignment: vscode.StatusBarAlignment, priority: number) {
		super();
		this.entry = this._register(vscode.window.createStatusBarItem(id, alignment, priority));
		this.entry.name = name;
	}

	protected showItem(owner: unknown, text: string) {
		this._showOwner = owner;
		this.entry.text = text;
		this.entry.show();
	}

	public hide(owner: unknown) {
		if (owner === this._showOwner) {
			this.entry.hide();
			this._showOwner = undefined;
		}
	}

	public forceHide() {
		this.entry.hide();
		this._showOwner = undefined;
	}
}

/**
 * A click on a status bar entry leaves the keyboard there after its menu has
 * closed. Call this before showing the menu, so that VS Code gives the keyboard
 * back to the image and its shortcuts go on working.
 */
export async function focusViewerFirst(): Promise<void> {
	await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
}
