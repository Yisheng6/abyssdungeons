// 幻妄天梯路由：信息查询 → 阵容编辑 → 席位列表 → 上榜/挑战
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery } from "../middleware";
import { requireAccount } from "../services/auth-service";
import { loadState } from "../services/char-state-service";
import {
  getArenaConfig, getSlotOf, rankName, availableClasses, getFormation,
  setFormation, getSlots, getArenaDaily, takeSlot, challenge,
} from "../services/arena-service";

async function auth(token: string): Promise<string> {
  try {
    return await requireAccount(token);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    throw new TRPCError({ code: msg === "FORBIDDEN" ? "FORBIDDEN" : "UNAUTHORIZED", message: "登录状态无效" });
  }
}

async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : "操作失败";
    throw new TRPCError({ code: "BAD_REQUEST", message: msg });
  }
}

export const arenaRouter = createRouter({
  // 基础信息：我的席位/段位/今日次数/阵容/可用职业
  info: publicQuery
    .input(z.object({ token: z.string().min(1).max(128) }))
    .query(async ({ input }) => {
      const username = await auth(input.token);
      const rec = await loadState(username);
      if (!rec?.state?.player) throw new TRPCError({ code: "NOT_FOUND", message: "角色不存在" });
      const s = rec.state as Record<string, any>;
      const cfg = getArenaConfig();
      const slot = await getSlotOf(username);
      return {
        slot, rankName: rankName(slot),
        daily: await getArenaDaily(username),
        teamSize: cfg.teamSize,
        totalSlots: cfg.totalSlots,
        attack: getFormation(s, "attack"),
        defense: getFormation(s, "defense"),
        classes: availableClasses(s),
        ranks: cfg.ranks,
        desc: cfg.desc,
      };
    }),

  // 全部席位（含空位，含各席位防守阵容）
  slots: publicQuery
    .input(z.object({ token: z.string().min(1).max(128) }))
    .query(async ({ input }) => {
      await auth(input.token);
      return getSlots();
    }),

  // 设置阵容（attack / defense）
  setFormation: publicQuery
    .input(z.object({
      token: z.string().min(1).max(128),
      kind: z.enum(["attack", "defense"]),
      classIds: z.array(z.string().min(1).max(32)).min(1).max(8),
    }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      return run(() => setFormation(username, input.kind, input.classIds));
    }),

  // 上榜（占空位，未上榜才能点）
  takeSlot: publicQuery
    .input(z.object({ token: z.string().min(1).max(128), slot: z.number().int().min(1).max(30) }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      return run(() => takeSlot(username, input.slot));
    }),

  // 挑战席位（服务端一次性模拟完整 3v3）
  challenge: publicQuery
    .input(z.object({ token: z.string().min(1).max(128), slot: z.number().int().min(1).max(30) }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      return run(() => challenge(username, input.slot));
    }),
});
