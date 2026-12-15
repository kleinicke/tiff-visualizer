"use strict";

/**
 * A tiny arithmetic expression evaluator for derived measurement columns.
 *
 * Written as a recursive-descent parser rather than `new Function`, for two
 * reasons: the webview runs under a Content Security Policy that forbids
 * `unsafe-eval`, and a stored expression that ships in a JSON sidecar must not
 * be able to execute anything when that sidecar is opened on another machine.
 *
 * Grammar:
 *
 *     expression := term (('+' | '-') term)*
 *     term       := unary (('*' | '/' | '%') unary)*
 *     unary      := ('-' | '+') unary | power
 *     power      := primary ('^' unary)?         -- right associative
 *     primary    := number | identifier | call | '(' expression ')'
 *     call       := identifier '(' [expression (',' expression)*] ')'
 *
 * `^` binds tighter than a leading minus, so `-a^2` is `-(a^2)` as in
 * mathematics, Python and MATLAB. The CSV export's pandas script rewrites `^`
 * as `**`, and both must give the same column.
 */

export type ExpressionScope = Record<string, number>;

interface Token {
	kind: 'number' | 'name' | 'op';
	value: string;
	position: number;
}

// Null prototypes: a column named "constructor" must not find Object's.
const FUNCTIONS: Record<string, (...args: number[]) => number> = Object.assign(Object.create(null), {
	abs: Math.abs,
	sqrt: Math.sqrt,
	log: Math.log,
	log10: Math.log10,
	log2: Math.log2,
	exp: Math.exp,
	min: Math.min,
	max: Math.max,
	pow: Math.pow,
	round: Math.round,
	floor: Math.floor,
	ceil: Math.ceil,
	sin: Math.sin,
	cos: Math.cos,
	tan: Math.tan,
	atan2: Math.atan2,
	sign: Math.sign,
});

const CONSTANTS: Record<string, number> = Object.assign(Object.create(null), {
	pi: Math.PI,
	e: Math.E,
});

export class ExpressionError extends Error {
	position: number;
	constructor(message: string, position: number) {
		super(message);
		this.name = 'ExpressionError';
		this.position = position;
	}
}

function tokenize(input: string): Token[] {
	const tokens: Token[] = [];
	let i = 0;
	while (i < input.length) {
		const ch = input[i];
		if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
		if ((ch >= '0' && ch <= '9') || (ch === '.' && /[0-9]/.test(input[i + 1] || ''))) {
			let j = i;
			let dots = 0;
			while (j < input.length && /[0-9.]/.test(input[j])) {
				if (input[j] === '.' && ++dots > 1) { throw new ExpressionError('A number has more than one decimal point', j); }
				j++;
			}
			// Scientific notation, e.g. 1e-3.
			if (j < input.length && (input[j] === 'e' || input[j] === 'E')) {
				let k = j + 1;
				if (input[k] === '+' || input[k] === '-') { k++; }
				if (/[0-9]/.test(input[k] || '')) {
					while (k < input.length && /[0-9]/.test(input[k])) { k++; }
					j = k;
				}
			}
			tokens.push({ kind: 'number', value: input.slice(i, j), position: i });
			i = j;
			continue;
		}
		if (/[A-Za-z_]/.test(ch)) {
			let j = i;
			while (j < input.length && /[A-Za-z0-9_.]/.test(input[j])) { j++; }
			tokens.push({ kind: 'name', value: input.slice(i, j), position: i });
			i = j;
			continue;
		}
		if ('+-*/%^(),'.includes(ch)) {
			tokens.push({ kind: 'op', value: ch, position: i });
			i++;
			continue;
		}
		throw new ExpressionError(`Unexpected character "${ch}"`, i);
	}
	return tokens;
}


type Ast =
	| { type: 'number'; value: number }
	| { type: 'constant'; value: number; name: string }
	| { type: 'column'; name: string }
	| { type: 'negate'; operand: Ast }
	| { type: 'binary'; op: '+' | '-' | '*' | '/' | '%' | '^'; left: Ast; right: Ast }
	| { type: 'call'; name: string; args: Ast[] };

function parse(source: string): Ast {
	const tokens = tokenize(source);
	let cursor = 0;

	const peek = (): Token | undefined => tokens[cursor];
	// The operator token itself, or undefined.
	const op = (token: Token | undefined, ops: string): Token | undefined =>
		token && token.kind === 'op' && ops.includes(token.value) ? token : undefined;
	const expect = (value: string): void => {
		const token = tokens[cursor];
		if (!token || token.value !== value) {
			throw new ExpressionError(`Expected "${value}"`, token ? token.position : source.length);
		}
		cursor++;
	};

	const parseExpression = (): Ast => {
		let left = parseTerm();
		for (let token = op(peek(), '+-'); token; token = op(peek(), '+-')) {
			cursor++;
			left = { type: 'binary', op: token.value as '+' | '-', left, right: parseTerm() };
		}
		return left;
	};

	const parseTerm = (): Ast => {
		let left = parseUnary();
		for (let token = op(peek(), '*/%'); token; token = op(peek(), '*/%')) {
			cursor++;
			left = { type: 'binary', op: token.value as '*' | '/' | '%', left, right: parseUnary() };
		}
		return left;
	};

	const parseUnary = (): Ast => {
		const token = op(peek(), '+-');
		if (token) {
			cursor++;
			const operand = parseUnary();
			return token.value === '-' ? { type: 'negate', operand } : operand;
		}
		return parsePower();
	};

	const parsePower = (): Ast => {
		const base = parsePrimary();
		if (op(peek(), '^')) {
			cursor++;
			// The exponent may carry its own sign and chain: 2^-1, 2^3^2.
			return { type: 'binary', op: '^', left: base, right: parseUnary() };
		}
		return base;
	};

	const parsePrimary = (): Ast => {
		const token = peek();
		if (!token) { throw new ExpressionError('Unexpected end of expression', source.length); }

		if (token.kind === 'number') {
			cursor++;
			const value = parseFloat(token.value);
			if (!Number.isFinite(value)) { throw new ExpressionError(`Invalid number "${token.value}"`, token.position); }
			return { type: 'number', value };
		}

		if (op(token, '(')) {
			cursor++;
			const inner = parseExpression();
			expect(')');
			return inner;
		}

		if (token.kind === 'name') {
			cursor++;
			const name = token.value;
			if (op(peek(), '(')) {
				cursor++;
				const args: Ast[] = [];
				if (peek() && peek()!.value !== ')') {
					args.push(parseExpression());
					while (op(peek(), ',')) { cursor++; args.push(parseExpression()); }
				}
				expect(')');
				if (!FUNCTIONS[name.toLowerCase()]) { throw new ExpressionError(`Unknown function "${name}"`, token.position); }
				return { type: 'call', name: name.toLowerCase(), args };
			}
			const constant = CONSTANTS[name.toLowerCase()];
			if (constant !== undefined) { return { type: 'constant', value: constant, name: name.toLowerCase() }; }
			return { type: 'column', name };
		}

		throw new ExpressionError(`Unexpected token "${token.value}"`, token.position);
	};

	const root = parseExpression();
	if (cursor < tokens.length) {
		throw new ExpressionError(`Unexpected token "${tokens[cursor].value}"`, tokens[cursor].position);
	}
	return root;
}

type Evaluator = (scope: ExpressionScope) => number;

function compileAst(node: Ast): Evaluator {
	switch (node.type) {
		case 'number':
		case 'constant': {
			const value = node.value;
			return () => value;
		}
		case 'column': {
			const name = node.name;
			// Unresolved identifiers evaluate to NaN rather than throwing: a
			// column that is empty for one ROI kind must not break the whole table.
			return scope => {
				const value = Object.prototype.hasOwnProperty.call(scope, name) ? scope[name] : undefined;
				return typeof value === 'number' ? value : NaN;
			};
		}
		case 'negate': {
			const operand = compileAst(node.operand);
			return scope => -operand(scope);
		}
		case 'binary': {
			const left = compileAst(node.left);
			const right = compileAst(node.right);
			switch (node.op) {
				case '+': return scope => left(scope) + right(scope);
				case '-': return scope => left(scope) - right(scope);
				case '*': return scope => left(scope) * right(scope);
				case '/': return scope => left(scope) / right(scope);
				// JavaScript's remainder keeps the dividend's sign (-7 % 3 is -1).
				case '%': return scope => left(scope) % right(scope);
				case '^': return scope => Math.pow(left(scope), right(scope));
			}
			break;
		}
		case 'call': {
			const fn = FUNCTIONS[node.name];
			const args = node.args.map(compileAst);
			return scope => fn(...args.map(arg => arg(scope)));
		}
	}
	throw new Error('unreachable');
}

/** Compile once, evaluate per row. */
export function compileExpression(source: string): (scope: ExpressionScope) => number {
	return compileAst(parse(source));
}

/** NumPy spellings of FUNCTIONS whose one-argument meaning matches. */
const NUMPY_UNARY: Record<string, string> = Object.assign(Object.create(null), {
	abs: 'np.abs', sqrt: 'np.sqrt', log: 'np.log', log10: 'np.log10', log2: 'np.log2',
	exp: 'np.exp', floor: 'np.floor', ceil: 'np.ceil', sin: 'np.sin', cos: 'np.cos',
	tan: 'np.tan', sign: 'np.sign',
});

/**
 * The same expression as Python, giving the column the panel shows. `column`
 * names a function returning a float Series for a column name, NaN where the
 * column is absent, as unresolved names are in the panel. `power` names
 * Math.pow over arrays: NaN for a NaN exponent and for 1 or -1 raised to an
 * infinite one, where C's pow, and NumPy's, give 1. Written from the parse tree, not by
 * rewriting text: pandas' `%` is a floored modulo (-7 % 3 is 2), `round`
 * rounds halves to even, integer columns refuse negative powers, and
 * `DataFrame.eval` knows neither `pi`, `max` nor `pow`. Division goes through
 * np.divide so a constant divided by zero is Infinity, not ZeroDivisionError.
 */
export function expressionToNumpy(source: string, column = 'col', power = 'js_pow'): string {
	const emit = (node: Ast): string => {
		switch (node.type) {
			// Floats, so that -0 stays negative as it does in JavaScript.
			case 'number': return Number.isInteger(node.value) && Math.abs(node.value) < 1e21 ? node.value.toFixed(1) : String(node.value);
			case 'constant': return node.name === 'pi' ? 'np.pi' : 'np.e';
			case 'column': return `${column}(${JSON.stringify(node.name)})`;
			case 'negate': return `(-${emit(node.operand)})`;
			case 'binary': {
				const left = emit(node.left);
				const right = emit(node.right);
				switch (node.op) {
					case '%': return `np.fmod(${left}, ${right})`;
					case '^': return `${power}(${left}, ${right})`;
					case '/': return `np.divide(${left}, ${right})`;
					default: return `(${left} ${node.op} ${right})`;
				}
			}
			case 'call': {
				const args = node.args.map(emit);
				const arg = (index: number) => args[index] ?? 'np.nan';
				switch (node.name) {
					case 'min':
					case 'max': {
						if (args.length === 0) { return node.name === 'min' ? 'np.inf' : '-np.inf'; }
						const pair = node.name === 'min' ? 'np.minimum' : 'np.maximum';
						return args.slice(1).reduce((acc, next) => `${pair}(${acc}, ${next})`, `(${args[0]} + 0.0)`);
					}
					case 'pow': return `${power}(${arg(0)}, ${arg(1)})`;
					case 'atan2': return `np.arctan2(${arg(0)}, ${arg(1)})`;
					// Math.round rounds halves up, -2.5 to -2.
					case 'round': return `np.floor(${arg(0)} + 0.5)`;
					default: return `${NUMPY_UNARY[node.name]}(${arg(0)})`;
				}
			}
		}
	};
	return emit(parse(source));
}

/** Names an expression references, for showing which columns it depends on. */
export function expressionDependencies(source: string): string[] {
	const names = new Set<string>();
	let tokens: Token[];
	try { tokens = tokenize(source); } catch { return []; }
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (token.kind !== 'name') { continue; }
		const isCall = tokens[i + 1] && tokens[i + 1].value === '(';
		if (isCall) { continue; }
		if (CONSTANTS[token.value.toLowerCase()] !== undefined) { continue; }
		names.add(token.value);
	}
	return Array.from(names);
}
