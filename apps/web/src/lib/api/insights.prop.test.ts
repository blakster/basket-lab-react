// @vitest-environment node
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FILING_FILE_REJECT_MESSAGE,
  FILING_MAX_BYTES,
  filingFileRejected,
  uploadFiling,
} from "./insights";

const baseNameArb = fc
  .string({ minLength: 1, maxLength: 24 })
  .filter((name) => !name.includes("/") && !name.includes("\\"));
const validExtArb = fc.constantFrom("xlsx", "xls", "xlsm", "csv");
const invalidExtArb = fc
  .string({ minLength: 0, maxLength: 8 })
  .filter((ext) => !/^(xlsx|xls|xlsm|csv)$/i.test(ext));

function fakeFile(name: string, size: number): File {
  return { name, size } as File;
}

describe("19b162a: one filing rejection rule for size and extension", () => {
  it("accepts exactly the supported extensions at or below 5 MB", () => {
    fc.assert(
      fc.property(
        baseNameArb,
        validExtArb,
        fc.boolean(),
        fc.integer({ min: 0, max: FILING_MAX_BYTES }),
        (base, ext, upper, size) => {
          const name = `${base}.${upper ? ext.toUpperCase() : ext}`;
          expect(filingFileRejected(fakeFile(name, size))).toBe(false);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("rejects unsupported extensions at any size and supported extensions over 5 MB", () => {
    fc.assert(
      fc.property(
        baseNameArb,
        fc.oneof(validExtArb, invalidExtArb),
        fc.integer({ min: 0, max: FILING_MAX_BYTES + 1024 }),
        (base, ext, size) => {
          const name = `${base}.${ext}`;
          const supported = /\.(xlsx|xls|xlsm|csv)$/i.test(name);
          const rejected = filingFileRejected(fakeFile(name, size));
          expect(rejected).toBe(!supported || size > FILING_MAX_BYTES);
        },
      ),
      { numRuns: 60 },
    );
    expect(filingFileRejected(fakeFile("a.xlsx", FILING_MAX_BYTES))).toBe(false);
    expect(filingFileRejected(fakeFile("a.xlsx", FILING_MAX_BYTES + 1))).toBe(true);
  });

  it("uploadFiling rejects before any network call for arbitrary invalid files", async () => {
    await fc.assert(
      fc.asyncProperty(
        baseNameArb,
        fc.oneof(validExtArb, invalidExtArb),
        fc.integer({ min: 0, max: FILING_MAX_BYTES + 1024 }),
        async (base, ext, size) => {
          const name = `${base}.${ext}`;
          const supported = /\.(xlsx|xls|xlsm|csv)$/i.test(name);
          if (supported && size <= FILING_MAX_BYTES) return;
          const fetchSpy = vi.spyOn(globalThis, "fetch");
          await expect(
            uploadFiling("118741", fakeFile(name, size)),
          ).rejects.toThrow(FILING_FILE_REJECT_MESSAGE);
          expect(fetchSpy).not.toHaveBeenCalled();
          fetchSpy.mockRestore();
        },
      ),
      { numRuns: 60 },
    );
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
