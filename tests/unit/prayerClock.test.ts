import { describe, expect, test } from "bun:test";
import { flagPrayers, indexOfNextToday, prayerClock } from "../../app/utils/prayerClock";

const at = (h: number, m = 0, s = 0) => h * 3600 + m * 60 + s;
const day = [
  { key: "Fajr", minutes: 5 * 60 },
  { key: "Dhuhr", minutes: 12 * 60 + 10 },
  { key: "Asr", minutes: 15 * 60 + 30 },
  { key: "Maghrib", minutes: 18 * 60 },
  { key: "Isha", minutes: 19 * 60 + 30 },
];
const names = (now: number) => {
  const c = prayerClock(day, now);
  return [c.previous?.key, c.next?.key];
};

describe("prayerClock", () => {
  test("moves through the day: next and previous advance one prayer at a time", () => {
    expect(names(at(6))).toEqual(["Fajr", "Dhuhr"]);
    expect(names(at(13))).toEqual(["Dhuhr", "Asr"]);
    expect(names(at(18, 30))).toEqual(["Maghrib", "Isha"]);
  });

  test("a time has passed from its own first second", () => {
    expect(names(at(12, 9, 59))).toEqual(["Fajr", "Dhuhr"]);
    expect(names(at(12, 10, 0))).toEqual(["Dhuhr", "Asr"]);
  });

  test("after the last prayer the next is tomorrow's first (midnight wraparound)", () => {
    const c = prayerClock(day, at(23, 59, 59));
    expect(c.allPassed).toBe(true);
    expect(c.beforeFirst).toBe(false);
    expect([c.previous?.key, c.next?.key]).toEqual(["Isha", "Fajr"]);
  });

  test("just after midnight the previous is yesterday's last", () => {
    const c = prayerClock(day, at(0, 0, 1));
    expect(c.allPassed).toBe(false);
    expect(c.beforeFirst).toBe(true);
    expect([c.previous?.key, c.next?.key]).toEqual(["Isha", "Fajr"]);
    expect([c.previousIndex, c.nextIndex]).toEqual([4, 0]);
  });

  test("a single time and an empty day do not break the wrap", () => {
    expect(prayerClock([day[0]!], at(23)).next?.key).toBe("Fajr");
    expect(prayerClock([day[0]!], at(23)).previous?.key).toBe("Fajr");
    const none = prayerClock([], at(12));
    expect([none.next, none.previous, none.nextIndex]).toEqual([null, null, -1]);
  });
});

describe("indexOfNextToday and flagPrayers", () => {
  test("-1 once the last time has passed; entries without a time are skipped", () => {
    expect(indexOfNextToday(day, at(20))).toBe(-1);
    expect(indexOfNextToday([{}, ...day], at(1))).toBe(1);
  });

  test("flags the next prayer and everything before it as past", () => {
    const flags = (i: number) => flagPrayers(day, i).map((p) => (p.isNext ? "next" : p.isPast ? "past" : "later"));
    expect(flags(2)).toEqual(["past", "past", "next", "later", "later"]);
    expect(flags(0)).toEqual(["next", "later", "later", "later", "later"]);
    // all passed: tomorrow's Fajr is next, and today's other times are behind us
    expect(flags(-1)).toEqual(["next", "past", "past", "past", "past"]);
  });
});
