// 升级经验曲线测试：配表驱动的分段幂次曲线（135级≈12天，270级≈180天目标）
import { describe, it, expect } from "vitest";
import { getExpForLevel } from "./services/config-service";
import { getExpNeed } from "./services/character-service";

describe("升级经验曲线", () => {
  it("前段：need = 200×level^1.7", () => {
    expect(getExpNeed(1)).toBe(200);
    expect(getExpNeed(10)).toBe(Math.floor(200 * Math.pow(10, 1.7)));
    expect(getExpNeed(135)).toBe(Math.floor(200 * Math.pow(135, 1.7)));
  });

  it("尾段：幂次长尾且在 135 处连续", () => {
    const n135 = getExpNeed(135);
    const n136 = getExpNeed(136);
    // 连续：136 级需求 ≈ 135 级 × (136/135)^5.8（误差 <2%）
    expect(n136 / n135).toBeGreaterThan(1.02);
    expect(n136 / n135).toBeLessThan(1.08);
    expect(getExpNeed(270)).toBe(Math.floor(200 * Math.pow(135, 1.7) * Math.pow(2, 5.8)));
  });

  it("全程单调递增", () => {
    for (let l = 2; l <= 270; l++) {
      expect(getExpNeed(l)).toBeGreaterThan(getExpNeed(l - 1));
    }
  });

  it("服务端 getExpNeed 与 getExpForLevel 一致", () => {
    for (const l of [1, 50, 100, 135, 136, 200, 269]) {
      expect(getExpNeed(l)).toBe(getExpForLevel(l));
    }
  });
});
