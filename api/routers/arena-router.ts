// 幻妄天梯路由：信息查询 → 阵容编辑 → 对手匹配 → 挑战结算 → 天梯榜
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery } from "../middleware";
import { requireAccount } from "../services/auth-service";
import { loadState } from "../services/char-state-service";
import {
  getArenaConfig, getRating, getRank, rankName, availableClasses, getFormation,
  setFormation, findOpponents, getArenaDaily, challenge, getArenaTop, registerOnLadder,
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
  // 基础信息：天梯分/名次/段位/今日次数/阵容/可用职业
  info: publicQuery
    .input(z.object({ token: z.string().min(1).max(128) }))
    .query(async ({ input }) => {
      const username = await auth(input.token);
      const rec = await loadState(username);
      if (!rec?.state?.player) throw new TRPCError({ code: "NOT_FOUND", message: "角色不存在" });
      const s = rec.state as Record<string, any>;
      const rating = await getRating(username);
      const cfg = getArenaConfig();
      return {
        rating, rank: await getRank(username, rating), rankName: rankName(rating),
        daily: await getArenaDaily(username),
        teamSize: cfg.teamSize,
        attack: getFormation(s, "attack"),
        defense: getFormation(s, "defense"),
        classes: availableClasses(s),
        ranks: cfg.ranks,
        desc: cfg.desc,
        baseRating: cfg.rating.base,
      };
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

  // 匹配对手（±matchRange 天梯分）
  opponents: publicQuery
    .input(z.object({ token: z.string().min(1).max(128) }))
    .query(async ({ input }) => {
      const username = await auth(input.token);
      return findOpponents(username);
    }),

  // 发起挑战（服务端一次性模拟完整 3v3）
  challenge: publicQuery
    .input(z.object({ token: z.string().min(1).max(128), target: z.string().min(1).max(64) }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      return run(() => challenge(username, input.target));
    }),

  // 登记上榜（空榜可直接占位，已有分数拒绝）
  register: publicQuery
    .input(z.object({ token: z.string().min(1).max(128) }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      return run(() => registerOnLadder(username));
    }),

  // 天梯榜
  leaderboard: publicQuery
    .input(z.object({ token: z.string().min(1).max(128) }).optional())
    .query(async () => getArenaTop(30)),
});
