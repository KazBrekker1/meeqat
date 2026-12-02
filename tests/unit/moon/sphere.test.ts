import { describe, expect, test } from "bun:test";
import { linearToSrgb8, moonView, prepareMoonMap, renderMoon } from "../../../app/utils/moon/sphere";
import { MOON_STYLES, STYLE_SRC, prepareGrey, renderStyle, type MoonStyle } from "../../../app/utils/moon/styles";

describe("linearToSrgb8", () => {
  test("is within one level of the exact gamma-2.2 curve everywhere in [0, 1]", () => {
    let worst = 0;
    for (let i = 0; i <= 200_000; i++) {
      const c = i / 200_000;
      worst = Math.max(worst, Math.abs(linearToSrgb8(c) - Math.round(Math.pow(c, 1 / 2.2) * 255)));
    }
    expect(worst).toBeLessThanOrEqual(1);
  });

  test("the near-black end is fine-grained, not a linear table's few coarse steps", () => {
    for (const c of [1e-6, 1e-5, 1e-4, 5e-4, 2e-3]) expect(Math.abs(linearToSrgb8(c) - Math.round(Math.pow(c, 1 / 2.2) * 255))).toBeLessThanOrEqual(1);
  });

  test("clamps and ignores junk", () => {
    expect([linearToSrgb8(0), linearToSrgb8(-1), linearToSrgb8(Number.NaN), linearToSrgb8(1), linearToSrgb8(7)]).toEqual([0, 0, 0, 255, 255]);
  });
});

// A synthetic equirectangular map: smooth bands plus a dark "mare", enough texture to catch NaNs.
const MW = 128, MH = 64;
const rgba = new Uint8ClampedArray(MW * MH * 4);
for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
  const v = 150 + 70 * Math.sin(x / 9) * Math.cos(y / 7) - (x > 40 && x < 70 && y > 20 && y < 40 ? 80 : 0), i = (y * MW + x) * 4;
  rgba[i] = v; rgba[i + 1] = v; rgba[i + 2] = v * 0.95; rgba[i + 3] = 255;
}
const img = { width: MW, height: MH, data: rgba };
const photo = prepareMoonMap(img, { contrast: 1.12 });
const grey = prepareGrey(img);

const params = (date: string) => {
  const v = moonView(new Date(date), 25.3, 51.5);
  return { subLon: v.libLon, subLat: v.libLat, poleAngle: v.poleAngle, phaseAngle: v.phaseAngle, limbAngle: v.limbAngle, disc: 0.72 };
};
const FULL = params("2026-11-24T14:00:00Z"), NEW = params("2026-12-09T14:00:00Z"); // full Moon, new Moon
const render = (style: MoonStyle, W: number, p = FULL) => renderStyle(style, { width: W, height: W, data: new Uint8ClampedArray(W * W * 4) }, STYLE_SRC[style].map === "photo" ? photo : grey, p);
const stats = (o: { width: number; data: Uint8ClampedArray }) => {
  let opaque = 0, covered = 0, lit = 0;
  for (let i = 0; i < o.width * o.width; i++) {
    const a = o.data[i * 4 + 3]!;
    if (a > 0) covered += a / 255;
    if (a === 255) { opaque++; lit += o.data[i * 4]! + o.data[i * 4 + 1]! + o.data[i * 4 + 2]!; }
  }
  return { opaque, covered, lit: lit / Math.max(1, opaque) };
};

describe("every moon style renders a sane disc", () => {
  for (const style of MOON_STYLES) {
    test(style, () => {
      const W = 160, R = (W * 0.72) / 2, out = render(style, W);
      const s = stats(out), area = Math.PI * R * R;
      expect(Math.abs(s.covered - area) / area).toBeLessThan(0.03); // anti-aliased coverage ≈ the disc's area
      expect(out.data[(W / 2 * W + W / 2) * 4 + 3]).toBe(255);
      expect(out.data[3]).toBe(0); // the corner is outside the disc
      expect(s.lit).toBeGreaterThan(3); // not a black (or NaN-zeroed) disc
      expect([...render(style, W).data]).toEqual([...out.data]); // same inputs, same pixels (no scratch leaking between renders)
    });
  }

  test("a full Moon is brighter than a new one, in every style", () => {
    for (const style of MOON_STYLES) expect([style, stats(render(style, 120)).lit > stats(render(style, 120, NEW)).lit]).toEqual([style, true]);
  });

  test("small sizes (the flat-tone paths) work too", () => {
    for (const style of MOON_STYLES) expect(stats(render(style, 40)).opaque).toBeGreaterThan(100);
  });

  test("photo style is renderMoon", () => {
    const W = 64, a = render("photo", W), b = renderMoon({ width: W, height: W, data: new Uint8ClampedArray(W * W * 4) }, photo, FULL);
    expect([...a.data]).toEqual([...b.data]);
  });
});
