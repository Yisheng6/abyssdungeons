// GM 管理路由：所有接口要求 token 对应账号在 data/admins.json 名单内
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery } from "../middleware";
import { requireAccount } from "../services/auth-service";
import {
  isAdmin, listPlayers, playerSummary, listSnapshots,
  rollbackToSnapshot, adjustPlayer, playerOpLog,
} from "../services/admin-service";

const tokenInput = z.object({ token: z.string().min(1).max(128) });

/** 校验管理员身份，返回管理员账号名 */
async function requireAdmin(token: string): Promise<string> {
  let username = "";
  try {
    username = await requireAccount(token);
  } catch {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "登录状态无效" });
  }
  if (!isAdmin(username)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "无管理员权限" });
  }
  return username;
}

const playerInput = tokenInput.extend({ playerName: z.string().min(1).max(64) });

export const adminRouter = createRouter({
  /** 是否管理员（前端用来决定是否显示管理入口） */
  check: publicQuery.input(tokenInput).query(async ({ input }) => {
    try {
      const username = await requireAccount(input.token);
      return { admin: isAdmin(username) };
    } catch {
      return { admin: false };
    }
  }),

  /** 玩家列表（按最近存档时间排序） */
  players: publicQuery.input(tokenInput).query(async ({ input }) => {
    await requireAdmin(input.token);
    return listPlayers();
  }),

  /** 存档摘要（等级/金币/钻石/经验/版本） */
  info: publicQuery.input(playerInput).query(async ({ input }) => {
    await requireAdmin(input.token);
    const s = await playerSummary(input.playerName);
    if (!s) throw new TRPCError({ code: "NOT_FOUND", message: "玩家不存在" });
    return s;
  }),

  /** 操作日志（定位刷 bug 行为） */
  oplog: publicQuery
    .input(playerInput.extend({ limit: z.number().int().min(1).max(300).optional() }))
    .query(async ({ input }) => {
      await requireAdmin(input.token);
      return playerOpLog(input.playerName, input.limit ?? 100);
    }),

  /** 快照列表（savebak 最近 3 版） */
  snapshots: publicQuery.input(playerInput).query(async ({ input }) => {
    await requireAdmin(input.token);
    return listSnapshots(input.playerName);
  }),

  /** 单人回档到指定快照 */
  rollback: publicQuery
    .input(playerInput.extend({ index: z.number().int().min(0).max(2) }))
    .mutation(async ({ input }) => {
      const op = await requireAdmin(input.token);
      return rollbackToSnapshot(input.playerName, input.index, op);
    }),

  /** 字段修正：金币/钻石/经验增减（扣除非法所得用负值） */
  adjust: publicQuery
    .input(playerInput.extend({
      gold: z.number().int().optional(),
      diamonds: z.number().int().optional(),
      exp: z.number().int().optional(),
    }))
    .mutation(async ({ input }) => {
    const op = await requireAdmin(input.token);
    return adjustPlayer(input.playerName, { gold: input.gold, diamonds: input.diamonds, exp: input.exp }, op);
  }),
});
