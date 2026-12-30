/**
 * A mailbox for host messages that arrive before the page listens.
 *
 * VS Code holds messages for a webview page that is still loading and hands
 * them over at the page's `load` event, or 200 ms after it wrote the HTML,
 * whichever comes first. Head stylesheets hold back the page's inline
 * scripts, and the viewer bundle loads later still, so with the 200 ms
 * fallback a message can reach a page that has no listener yet, and is lost.
 *
 * {@link VIEWER_INBOX_SCRIPT} runs as the page's first script and keeps every
 * message in arrival order. The source bootstrap claims the chunks of its own
 * source (`claim`), which the inbox then stops keeping, and the viewer takes
 * the rest when it installs its listener ({@link takeViewerInbox}). So the
 * host may post as soon as it has data. Pages without the script (the
 * standalone site, JetBrains, Python) have no inbox and behave as before.
 */

export const VIEWER_INBOX_GLOBAL = '__tiffVisualizerInbox';

/** Inline script for the page's `<head>`, before any stylesheet; plain ES5, no tags. */
export const VIEWER_INBOX_SCRIPT = `(function () {
	var messages = [];
	var claimed = [];
	var inbox = window.${VIEWER_INBOX_GLOBAL} = {
		messages: messages,
		claimed: claimed,
		listener: function (event) {
			if (event.origin !== window.origin) return;
			for (var i = 0; i < claimed.length; i++) if (claimed[i](event.data)) return;
			messages.push(event.data);
		},
		claim: function (match) {
			claimed.push(match);
			var taken = [];
			for (var i = 0; i < messages.length;) {
				if (match(messages[i])) taken.push(messages.splice(i, 1)[0]); else i++;
			}
			return taken;
		}
	};
	window.addEventListener('message', inbox.listener);
}());`;

interface ViewerInbox {
	messages: unknown[];
	claimed: Array<(message: unknown) => boolean>;
	listener: (event: MessageEvent) => void;
	claim(match: (message: unknown) => boolean): unknown[];
}

/**
 * Stops the inbox and returns what it kept, oldest first. Call it in the
 * same task that installs the real listener, so no message falls between them.
 */
export function takeViewerInbox(target: Window = window): unknown[] {
	const holder = target as unknown as Record<string, ViewerInbox | undefined>;
	const inbox = holder[VIEWER_INBOX_GLOBAL];
	if (!inbox || !Array.isArray(inbox.messages)) { return []; }
	target.removeEventListener('message', inbox.listener);
	delete holder[VIEWER_INBOX_GLOBAL];
	// The bootstrap still references the inbox. A claim's closure can
	// retain the reader and its entire source buffer after handoff.
	if (Array.isArray(inbox.claimed)) { inbox.claimed.length = 0; }
	return inbox.messages.splice(0);
}
