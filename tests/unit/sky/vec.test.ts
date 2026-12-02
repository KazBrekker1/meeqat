import { describe, expect, test } from "bun:test";
import { RAD, angleBetween, cameraToColumnMajor, mulMat, mulVec, vecFromAltAz, vecFromRaDec, wrapPi, wrapTau, type Mat3, type Vec3 } from "../../../app/utils/sky/vec";

const close = (a: ArrayLike<number>, b: ArrayLike<number>) => [...Array(b.length).keys()].forEach((i) => expect(a[i]!).toBeCloseTo(b[i]!, 12));

describe("vec", () => {
  test("horizon frame: x east, y north, z up", () => {
    close(vecFromAltAz(90 * RAD, 0), [0, 0, 1]);
    close(vecFromAltAz(0, 90 * RAD), [1, 0, 0]);
    close(vecFromAltAz(0, 0), [0, 1, 0]);
  });

  test("equatorial frame: x toward RA 0h, z toward the pole", () => {
    close(vecFromRaDec(0, 0), [1, 0, 0]);
    close(vecFromRaDec(90 * RAD, 0), [0, 1, 0]);
    close(vecFromRaDec(1.234, 90 * RAD), [0, 0, 1]);
  });

  test("matrix products, and mulVec reads at an offset", () => {
    const I: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const R: Mat3 = [0, -1, 0, 1, 0, 0, 0, 0, 1]; // 90° about z
    expect(mulMat(I, R)).toEqual(R);
    close(mulMat(R, R), [-1, 0, 0, 0, -1, 0, 0, 0, 1]);
    close(mulVec(R, new Float32Array([9, 9, 9, 1, 0, 0]), 3), [0, 1, 0]);
  });

  test("cameraToColumnMajor is (camera rows · rot) in WebGL's column-major order", () => {
    const r: Vec3 = [0.6, 0.8, 0], u: Vec3 = [-0.48, 0.36, 0.8], f: Vec3 = [0.64, -0.48, 0.6]; // an orthonormal basis
    const rot: Mat3 = [0.2, -0.5, 0.84, 0.9, 0.4, 0.1, -0.3, 0.7, 0.65];
    const rowMajor = mulMat([...r, ...u, ...f] as Mat3, rot);
    const out = cameraToColumnMajor(new Float32Array(9), r, u, f, rot);
    for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) expect(out[col * 3 + row]!).toBeCloseTo(rowMajor[row * 3 + col]!, 6);
  });

  test("angle wrapping and the angle between directions", () => {
    expect(wrapTau(-0.5)).toBeCloseTo(2 * Math.PI - 0.5, 12);
    expect(wrapPi(3 * Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 12);
    expect(angleBetween(vecFromAltAz(0, 0), vecFromAltAz(0, 30 * RAD)) / RAD).toBeCloseTo(30, 9);
    expect(angleBetween(vecFromAltAz(0, 0), vecFromAltAz(1e-7, 0))).toBeCloseTo(1e-7, 15);
  });
});
