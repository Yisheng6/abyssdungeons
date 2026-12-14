// 等阶奖励（方案A：裸装全属性百分比累乘）
// 每阶 +8%，T2=+8% … T9=+64%；只乘裸装（基础+成长），不乘装备
import { describe, it, expect } from "vitest";
import { recomputePlayer } from "../api/services/character-service";
import { getTierRules } from "../api/services/config-service";

const mkP = (tier: number, level = 135): Record<string, unknown> => ({
  name: "测试者", classId: "warrior", level, tier,
  exp: 0, gold: 0, diamonds: 0, maxLayer: 30,
});

describe("等阶百分比奖励", () => {
  it("配置为每阶 pct 0.08", () => {
    const rules = getTierRules() as { rewards: Array<{ pct?: number } | null> };
    expect(rules.rewards[0]).toBe(null);
    for (let t = 1; t < 9; t++) expect(rules.rewards[t]?.pct).toBe(0.08);
  });

  it("T2 裸装 ×1.08，T6 ×1.40，T9 ×1.64（逐键四舍五入）", () => {
    const t1 = recomputePlayer(mkP(1), {}, {});
    for (const [tier, mult] of [[2, 1.08], [6, 1.4], [9, 1.64]] as const) {
      const tn = recomputePlayer(mkP(tier), {}, {});
      for (const k of Object.keys(t1.stats)) {
        expect(tn.stats[k], `${k} @T${tier}`).toBe(Math.round(t1.stats[k] * mult));
      }
    }
  });

  it("装备属性不被百分比放大", () => {
    const weapon = { id: "w1", name: "测试大剑", slot: "weapon", quality: "epic", stats: { atk: 1000 } };
    const naked9 = recomputePlayer(mkP(9), {}, {});
    const geared9 = recomputePlayer(mkP(9), { weapon }, {});
    // 无 setTier → tierScale=1，装备攻击力原样叠加
    expect(geared9.stats.atk - naked9.stats.atk).toBe(1000);
  });

  it("T1 无奖励（与未进阶相同）", () => {
    const a = recomputePlayer(mkP(1), {}, {});
    const b = recomputePlayer(mkP(1, 270), {}, {});
    expect(a.stats.atk).toBeGreaterThan(0);
    expect(b.stats.atk).toBeGreaterThan(a.stats.atk); // 等级成长仍在
  });
});
