// 外神锻造测试：进阶锻造（8阶胚子+传说素材→同部位9阶）与套装兑换（素材→指定9阶）
import { describe, it, expect, beforeEach } from "vitest";
import { opForgeAdvance, opGodExchange } from "./services/char-ops-service";
import { getForgeConfig } from "./services/config-service";
import type { PersistedState } from "./services/char-state-service";

const mkState = (): PersistedState => ({
  player: {
    name: "阿豪", classId: "warrior", level: 300, exp: 0, gold: 1000000, diamonds: 0,
    tier: 9, maxLayer: 300, hp: 1000, maxHp: 1000, mp: 100, maxMp: 100,
    atk: 500, def: 300, mag: 10, mdef: 100, agi: 10, luk: 10, con: 100, wil: 50,
    skills: [], skillPoints: 0,
  } as never,
  equipment: {},
  inventory: [
    { uid: "u_t8", id: "eq_warrior_8_weapon", name: "测试8阶剑", type: "equipment", slot: "weapon", quality: "epic", quantity: 1, setTier: 8, stats: { atk: 900 } },
    { uid: "u_t7", id: "eq_warrior_7_weapon", name: "测试7阶剑", type: "equipment", slot: "weapon", quality: "epic", quantity: 1, setTier: 7, stats: { atk: 600 } },
    { id: "mat_chaos_core", name: "原初混沌核", type: "material", quality: "legendary", quantity: 5 },
    { id: "mat_gate_key", name: "万物归一之匙", type: "material", quality: "legendary", quantity: 5 },
    { id: "mat_flute_echo", name: "无名之笛的残响", type: "material", quality: "epic", quantity: 4 },
  ],
  talents: {},
  classSaves: {},
  activeClassId: "warrior",
} as never);

describe("外神锻造", () => {
  let s: PersistedState;
  beforeEach(() => { s = mkState(); });

  it("进阶锻造：8 阶胚子 + 传说素材×3 + 金币 → 同部位 9 阶装备，胚子被消耗", () => {
    const r = opForgeAdvance(s, "u_t8");
    expect(r.success).toBe(true);
    const inv = (s as never as { inventory: Array<{ uid?: string; id: string; setTier?: number; slot?: string; quantity: number }> }).inventory;
    expect(inv.some((i) => i.uid === "u_t8")).toBe(false);
    const forged = inv.find((i) => i.type === "equipment" && i.setTier === 9);
    expect(forged).toBeTruthy();
    expect(forged!.slot).toBe("weapon");
    expect(forged!.id.startsWith("eq_warrior_9")).toBe(true); // 优先本职业套装
    // 传说素材混合扣除 3 个
    const left = inv.filter((i) => i.id.startsWith("mat_") && i.quality === "legendary").reduce((n, i) => n + i.quantity, 0);
    expect(left).toBe(10 - 3);
    expect((s as never as { player: { gold: number } }).player.gold).toBe(1000000 - getForgeConfig().advance.gold);
  });

  it("进阶锻造：7 阶装备不能作为胚子", () => {
    const r = opForgeAdvance(s, "u_t7");
    expect(r.success).toBe(false);
  });

  it("进阶锻造：素材不足时失败", () => {
    const inv = (s as never as { inventory: Array<{ id: string; quantity: number }> }).inventory;
    for (const i of inv) if (i.id === "mat_chaos_core" || i.id === "mat_gate_key") i.quantity = 1;
    expect(opForgeAdvance(s, "u_t8").success).toBe(false);
  });

  it("套装兑换：传说×8 + 史诗×4 + 金币 → 指定 9 阶装备", () => {
    const inv0 = (s as never as { inventory: Array<{ id: string; quantity: number }> }).inventory;
    for (const i of inv0) if (i.id === "mat_chaos_core" || i.id === "mat_gate_key") i.quantity = 5;
    const r = opGodExchange(s, "eq_warrior_9_helmet");
    expect(r.success).toBe(true);
    const inv = (s as never as { inventory: Array<{ id: string; type: string; setTier?: number; slot?: string }> }).inventory;
    expect(inv.some((i) => i.type === "equipment" && i.setTier === 9 && i.slot === "helmet")).toBe(true);
    expect((s as never as { player: { gold: number } }).player.gold).toBe(1000000 - getForgeConfig().exchange.gold);
  });

  it("套装兑换：非 9 阶装备拒绝兑换", () => {
    expect(opGodExchange(s, "eq_warrior_8_weapon").success).toBe(false);
  });

  it("套装兑换：史诗素材不足时失败", () => {
    const inv = (s as never as { inventory: Array<{ id: string; quantity: number }> }).inventory;
    for (const i of inv) if (i.id === "mat_flute_echo") i.quantity = 1;
    expect(opGodExchange(s, "eq_warrior_9_helmet").success).toBe(false);
  });
});
