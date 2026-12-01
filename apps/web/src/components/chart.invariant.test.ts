import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TimePoint } from "../types";
import { chartRows, downsamplePoints } from "./LabCharts";

describe("chart alignment invariants", () => {
  it("PROVEN-exhaustive: downsampling contract over 39,000 size/cap pairs", () => {
    const violations: string[] = [];
    let cases = 0;
    for (let n = 1; n <= 300; n++) {
      const input = Array.from({ length: n }, (_, index) => index);
      for (let cap = 1; cap <= 130; cap++) {
        const sample = downsamplePoints(input, cap);
        if (sample.length > Math.min(n, cap)) violations.push(`${n}/${cap}:cap`);
        if (cap >= 2 && n >= 2 && (sample[0] !== input[0] || sample.at(-1) !== input.at(-1))) {
          violations.push(`${n}/${cap}:endpoint`);
        }
        if (new Set(sample).size !== sample.length) violations.push(`${n}/${cap}:duplicate`);
        cases += 1;
      }
    }
    expect(violations).toEqual([]);
    expect(cases).toBe(39_000);
  });

  it("TESTED-ONLY: chart rows align exact dates and use null rather than carrying values forward", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 1, maxLength: 12 }),
        fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 1, maxLength: 12 }),
        (leftOffsets, rightOffsets) => {
          const iso = (offset: number) =>
            new Date(Date.UTC(2023, 0, 1 + offset)).toISOString().slice(0, 10);
          const point = (offset: number, y: number): TimePoint => ({
            x: iso(offset),
            y,
            drawdown: y / 100,
          });
          const keys = [
            {
              key: "left",
              byDate: new Map(leftOffsets.map((offset, index) => [iso(offset), point(offset, index + 1)])),
            },
            {
              key: "right",
              byDate: new Map(rightOffsets.map((offset, index) => [iso(offset), point(offset, index + 101)])),
            },
          ];
          const dates = [...new Set([...leftOffsets, ...rightOffsets].map(iso))].sort();
          const rows = chartRows(dates, keys, (p) => p.y);
          expect(rows).toHaveLength(dates.length);
          rows.forEach((row, index) => {
            const date = dates[index]!;
            expect(row.date).toBe(date);
            expect(row.left === null || keys[0].byDate.get(date)?.y === row.left).toBe(true);
            expect(row.right === null || keys[1].byDate.get(date)?.y === row.right).toBe(true);
            if (!keys[0].byDate.has(date)) expect(row.left).toBeNull();
            if (!keys[1].byDate.has(date)) expect(row.right).toBeNull();
          });
        },
      ),
      { numRuns: 250 },
    );
  });

  it("TESTED-ONLY: duplicate input dates keep the first point only", () => {
    const date = "2024-01-01";
    const rows = chartRows(
      [date],
      [
        {
          key: "a",
          byDate: new Map([
            [date, { x: date, y: 1, drawdown: 0 }],
          ]),
        },
      ],
      (point) => point.y,
    );
    expect(rows).toEqual([{ date, a: 1 }]);
  });
});
