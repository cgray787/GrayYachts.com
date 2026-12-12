import { describe, expect, it } from "vitest";
import { applyVerification, buildVerifyQuestions, trimPageText, PAGE_TEXT_LIMIT, type VerifiableRecord } from "./scrape-verify";

const base: VerifiableRecord = {
  name: "2008 Christensen 157", builder: "Christensen", model: "157", year: 2008,
  lengthFt: 157, beamFt: 29.5, maxSpeed: 16, cabins: 5, engine: "2x CAT 3512B", range: 4000,
};

describe("buildVerifyQuestions", () => {
  it("asks only about present fields, identity always", () => {
    const q = buildVerifyQuestions({ ...base, beamFt: null, range: null, cabins: null });
    expect(Object.keys(q).sort()).toEqual(["engine", "identity", "length_ft", "max_speed_kn", "year"].sort());
  });
});

describe("applyVerification", () => {
  it("drops builder/model/name when the page is about a different boat", () => {
    const r = applyVerification({ ...base, builder: "Benetti", model: "Classic 120", name: "Benetti Classic 120" }, {
      identity: { choice: "contradicted", confidence: 0.95 },
    });
    expect(r.identityContradicted).toBe(true);
    expect(r.record.builder).toBeNull();
    expect(r.record.model).toBeNull();
    expect(r.flags[0]).toMatch(/identity/);
  });
  it("nulls a contradicted spec and keeps a supported one", () => {
    const r = applyVerification(base, {
      identity: { choice: "supported", confidence: 0.9 },
      beam_ft: { choice: "contradicted", confidence: 0.9 },
      length_ft: { choice: "supported", confidence: 0.9 },
    });
    expect(r.record.beamFt).toBeNull();
    expect(r.record.lengthFt).toBe(157);
    expect(r.flags).toHaveLength(1);
    expect(r.flags[0]).toMatch(/^beam:/);
  });
  it("drops a silent numeric spec instead of keeping it as a fact", () => {
    const r = applyVerification(base, { identity: { choice: "supported", confidence: 0.9 }, range_nm: { choice: "silent", confidence: 0.8 } });
    expect(r.record.range).toBeNull();
    expect(r.flags[0]).toMatch(/range: 4000 is not stated/);
    expect(r.flags[0]).toMatch(/dropped/);
  });
  it("treats a low-confidence contradiction as unconfirmed, not dropped", () => {
    const r = applyVerification(base, { identity: { choice: "contradicted", confidence: 0.5 }, cabins: { choice: "contradicted", confidence: 0.55 } });
    expect(r.identityContradicted).toBe(false);
    expect(r.record.cabins).toBe(5);
    expect(r.flags[0]).toMatch(/unconfirmed/);
  });

  it("keeps a silent value when the page text states it", () => {
    const r = applyVerification(base, {
      identity: { choice: "silent", confidence: 0.95 },
      length_ft: { choice: "silent", confidence: 0.95 },
      beam_ft: { choice: "silent", confidence: 0.95 },
      engine: { choice: "silent", confidence: 0.95 },
    }, { pageText: "LOA 157'. Beam 29' 6\". Twin CAT 3512B diesels." });
    expect(r.record.lengthFt).toBe(157);
    expect(r.record.beamFt).toBe(29.5);
    expect(r.record.engine).toBe("2x CAT 3512B");
    expect(r.flags).toHaveLength(0);
  });

  it("still drops a silent value the page text does not state", () => {
    const r = applyVerification(base, { range_nm: { choice: "silent", confidence: 0.9 } }, {
      pageText: "LOA 157 ft. The listing does not mention range.",
    });
    expect(r.record.range).toBeNull();
    expect(r.flags[0]).toMatch(/dropped/);
  });

  it("never drops a spec-row value, and restores it over an unstated model value", () => {
    const kept = applyVerification(base, {
      beam_ft: { choice: "contradicted", confidence: 0.99 },
      engine: { choice: "silent", confidence: 0.99 },
    }, {
      pageText: "no specifications in this text",
      specValues: { beamFt: base.beamFt, engine: base.engine },
    });
    expect(kept.record.beamFt).toBe(29.5);
    expect(kept.record.engine).toBe("2x CAT 3512B");
    expect(kept.flags).toHaveLength(0);

    const restored = applyVerification({ ...base, lengthFt: 99 }, {
      length_ft: { choice: "silent", confidence: 0.99 },
    }, {
      pageText: "Length 157 ft",
      specValues: { lengthFt: 157 },
    });
    expect(restored.record.lengthFt).toBe(157);
    expect(restored.flags).toHaveLength(0);
  });
});

describe("trimPageText", () => {
  it("collapses whitespace and caps length", () => {
    expect(trimPageText("a   b\n\n c")).toBe("a b c");
    expect(trimPageText("x".repeat(PAGE_TEXT_LIMIT + 500))).toHaveLength(PAGE_TEXT_LIMIT);
  });
});
