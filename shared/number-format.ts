// Number formatting shared by every host. No DOM or IDE dependencies.

/** Short text for a sample value. Integers keep every digit; very small and very large fractions use an exponent. */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const absolute = Math.abs(value);
  if (Number.isInteger(value) && absolute < 1e15) return String(value);
  if (absolute < 0.001 || absolute >= 1e9) return value.toExponential(3);
  return String(Number(value.toFixed(4)));
}

/** `[min, max]`. Distinct ends stay distinguishable even for a very narrow range. */
export function formatRange(min: number, max: number): string {
  const low = formatNumber(min), high = formatNumber(max);
  return min !== max && low === high ? `[${min}, ${max}]` : `[${low}, ${high}]`;
}
