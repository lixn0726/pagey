import { describe, expect, test } from "bun:test";
import {
  DEFAULT_OUTLINE_WIDTH,
  MAX_OUTLINE_WIDTH,
  MIN_OUTLINE_WIDTH,
  clampOutlineWidth,
  computeDraggedOutlineWidth,
} from "./outlineResizer";

describe("outlineResizer width clamping & drag math", () => {
  test("clampOutlineWidth falls back to default for non-finite or non-positive values", () => {
    expect(clampOutlineWidth(0)).toBe(DEFAULT_OUTLINE_WIDTH);
    expect(clampOutlineWidth(-50)).toBe(DEFAULT_OUTLINE_WIDTH);
    expect(clampOutlineWidth(Number.NaN)).toBe(DEFAULT_OUTLINE_WIDTH);
    expect(clampOutlineWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_OUTLINE_WIDTH);
  });

  test("clampOutlineWidth clamps to [MIN_OUTLINE_WIDTH, MAX_OUTLINE_WIDTH] and rounds", () => {
    expect(clampOutlineWidth(MIN_OUTLINE_WIDTH)).toBe(160);
    expect(clampOutlineWidth(DEFAULT_OUTLINE_WIDTH)).toBe(236);
    expect(clampOutlineWidth(MAX_OUTLINE_WIDTH)).toBe(480);
    expect(clampOutlineWidth(80)).toBe(MIN_OUTLINE_WIDTH);
    expect(clampOutlineWidth(900)).toBe(MAX_OUTLINE_WIDTH);
    expect(clampOutlineWidth(280.6)).toBe(281);
  });

  test("computeDraggedOutlineWidth increases right, decreases left, and clamps bounds", () => {
    expect(computeDraggedOutlineWidth(236, 300, 364)).toBe(300);
    expect(computeDraggedOutlineWidth(236, 300, 250)).toBe(186);
    expect(computeDraggedOutlineWidth(236, 300, 100)).toBe(MIN_OUTLINE_WIDTH);
    expect(computeDraggedOutlineWidth(400, 300, 500)).toBe(MAX_OUTLINE_WIDTH);
  });
});
