// Small vector helpers for the sky. Directions are unit 3-vectors; matrices are row-major 3×3.
// Horizon frame: x east, y north, z up. Equatorial frame: x toward RA 0h, z toward the north pole.

export type Vec3 = [number, number, number];
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export const RAD = Math.PI / 180;
export const TAU = Math.PI * 2;

export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
/** Angle wrapped to [0, 2π). */
export const wrapTau = (a: number) => ((a % TAU) + TAU) % TAU;
/** Angle wrapped to (−π, π]. */
export const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function vecFromRaDec(ra: number, dec: number): Vec3 {
  const c = Math.cos(dec);
  return [c * Math.cos(ra), c * Math.sin(ra), Math.sin(dec)];
}

/** Horizon direction for an altitude and an azimuth (from north, eastward), radians. */
export function vecFromAltAz(alt: number, az: number): Vec3 {
  const c = Math.cos(alt);
  return [c * Math.sin(az), c * Math.cos(az), Math.sin(alt)];
}

export function altAzOf(d: ArrayLike<number>, o = 0): { alt: number; az: number } {
  return { alt: Math.asin(clamp(d[o + 2]!, -1, 1)), az: wrapTau(Math.atan2(d[o]!, d[o + 1]!)) };
}

export function mulMat(a: Mat3, b: Mat3): Mat3 {
  const m = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) m[i * 3 + j] = a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!;
  return m;
}

/** m · v, reading v from `o` (so it works on packed Float32Arrays too). */
export function mulVec(m: Mat3, v: ArrayLike<number>, o = 0): Vec3 {
  const x = v[o]!, y = v[o + 1]!, z = v[o + 2]!;
  return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
}

/** m · v written into `out` (reads v at `o`); `out` may not alias `v`. */
export function mulVecInto(m: Mat3, v: ArrayLike<number>, o: number, out: { [i: number]: number }): void {
  const x = v[o]!, y = v[o + 1]!, z = v[o + 2]!;
  out[0] = m[0] * x + m[1] * y + m[2] * z;
  out[1] = m[3] * x + m[4] * y + m[5] * z;
  out[2] = m[6] * x + m[7] * y + m[8] * z;
}

/** Angle between two unit vectors, radians (stable for tiny angles). */
export function angleBetween(a: Vec3, b: Vec3): number {
  const cx = a[1] * b[2] - a[2] * b[1], cy = a[2] * b[0] - a[0] * b[2], cz = a[0] * b[1] - a[1] * b[0];
  return Math.atan2(Math.hypot(cx, cy, cz), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
}

/** (rows `r`, `u`, `f` as a matrix) · `rot`, written column-major into `out` for gl.uniformMatrix3fv. No allocation. */
export function cameraToColumnMajor(out: Float32Array, r: Vec3, u: Vec3, f: Vec3, rot: Mat3): Float32Array {
  for (let j = 0; j < 3; j++) {
    const a = rot[j]!, b = rot[3 + j]!, c = rot[6 + j]!;
    out[j * 3] = r[0] * a + r[1] * b + r[2] * c;
    out[j * 3 + 1] = u[0] * a + u[1] * b + u[2] * c;
    out[j * 3 + 2] = f[0] * a + f[1] * b + f[2] * c;
  }
  return out;
}
