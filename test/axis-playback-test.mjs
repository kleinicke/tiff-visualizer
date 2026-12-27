import assert from 'node:assert/strict';
import { AxisPlayback } from '../out/media/modules/axis-playback.js';

// A clock the test moves by itself.
let now = 0;
let timers = [];
performance.now = () => now;
globalThis.setTimeout = (run, delay) => { const timer = { run, at: now + delay }; timers.push(timer); return timer; };
globalThis.clearTimeout = timer => { timers = timers.filter(other => other !== timer); };
function advance(ms) {
	const end = now + ms;
	for (;;) {
		const next = timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
		if (!next) { break; }
		clearTimeout(next);
		now = Math.max(now, next.at);
		next.run();
	}
	now = end;
}

function viewer({ size = 5, loadMs = 0, available } = {}) {
	const state = { size, value: 0, visited: [], readyAt: 0, gone: false };
	const film = new AxisPlayback({
		axis: () => state.gone ? undefined : { size: state.size, value: state.value, available,
			go: index => { state.value = index; state.visited.push(index); state.readyAt = now + loadMs; } },
		loading: () => now < state.readyAt,
		changed: () => {},
	});
	return { state, film };
}

{ // Ten planes a second, from the end back to the start.
	const { state, film } = viewer();
	film.toggle('T');
	advance(950);
	assert.deepEqual(state.visited, [1, 2, 3, 4, 0, 1, 2, 3, 4, 0]);
	film.toggle('T');
	assert.equal(film.playing, null);
	advance(1000);
	assert.equal(state.visited.length, 10);
}
{ // Slow planes are all shown, one after the other, without a rush afterwards.
	const { state, film } = viewer({ size: 100, loadMs: 250 });
	film.toggle('T');
	advance(2600);
	assert.ok(state.visited.length >= 10 && state.visited.length <= 11, String(state.visited.length));
	assert.deepEqual(state.visited, state.visited.map((_, i) => i + 1));
	film.stop();
}
{ // Planes the file lacks are stepped over.
	const { state, film } = viewer({ available: index => index !== 2 && index !== 3 });
	film.toggle('T');
	advance(250);
	assert.deepEqual(state.visited, [1, 4, 0]);
	film.stop();
}
{ // Moving the slider, another axis length or another file ends the film.
	for (const change of [state => { state.value = 3; }, state => { state.size = 9; }, state => { state.gone = true; }]) {
		const { state, film } = viewer();
		film.toggle('T');
		advance(50);
		change(state);
		advance(11_000);
		assert.equal(film.playing, null);
		assert.deepEqual(state.visited, [1]);
	}
}
{ // The speed can change while it plays.
	const { state, film } = viewer({ size: 1000 });
	film.toggle('T', 2);
	advance(990);
	assert.equal(state.visited.length, 2);
	film.setRate(30);
	advance(1000);
	assert.ok(Math.abs(state.visited.length - 32) <= 1, String(state.visited.length));
	film.stop();
}
console.log('Axis playback tests passed');
