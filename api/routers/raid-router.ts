// 组队副本路由：房间创建 → 邀请加入 → 站位调整 → 锁阵开打 → 动作提交 → 状态轮询
// 战斗状态全程托管服务端（Redis），客户端只提交意图 + 轮询增量播报
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery } from "../middleware";
import { requireAccount } from "../services/auth-service";
import {
  createRoom, joinRoom, leaveRoom, setSlot, startRaid,
  submitAction, abandonRaid, getRaidState, getRaidDungeons, getRaidDaily,
} from "../services/raid-service";

async function auth(token: string): Promise<string> {
  try {
    return await requireAccount(token);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    throw new TRPCError({ code: msg === "FORBIDDEN" ? "FORBIDDEN" : "UNAUTHORIZED", message: "登录状态无效" });
  }
}

// 业务错误统一转 BAD_REQUEST，把可读信息带给前端
async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : "操作失败";
    throw new TRPCError({ code: "BAD_REQUEST", message: msg });
  }
}

export const raidRouter = createRouter({
  // 副本列表（大厅展示）
  dungeons: publicQuery.query(() => getRaidDungeons()),

  // 今日共享挑战次数（全部外神副本互通）
  daily: publicQuery
    .input(z.object({ token: z.string().min(1).max(128) }))
    .query(async ({ input }) => {
      const username = await auth(input.token);
      return getRaidDaily(username);
    }),

  // 创建房间（自动占 1 号位，返回邀请码）
  create: publicQuery
    .input(z.object({ token: z.string().min(1).max(128), dungeonId: z.string().min(1).max(32) }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      return run(() => createRoom(username, input.dungeonId));
    }),

  // 邀请码加入
  join: publicQuery
    .input(z.object({ token: z.string().min(1).max(128), inviteCode: z.string().min(4).max(8) }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      return run(() => joinRoom(username, input.inviteCode));
    }),

  // 离开（waiting 专用；队长离开 = 解散）
  leave: publicQuery
    .input(z.object({ token: z.string().min(1).max(128) }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      return run(() => leaveRoom(username));
    }),

  // 调整站位（waiting 专用，只能移动自己，目标位有人则互换）
  setSlot: publicQuery
    .input(z.object({ token: z.string().min(1).max(128), slot: z.number().int().min(1).max(4) }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      await run(() => setSlot(username, input.slot));
      return { success: true };
    }),

  // 锁阵开打（仅队长）
  start: publicQuery
    .input(z.object({ token: z.string().min(1).max(128) }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      await run(() => startRaid(username));
      return { success: true };
    }),

  // 提交本回合动作（只记录意图，心跳统一结算）
  act: publicQuery
    .input(z.object({
      token: z.string().min(1).max(128),
      action: z.object({
        type: z.enum(["attack", "skill", "defend"]),
        skillId: z.string().optional(),
      }),
    }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      return run(() => submitAction(username, input.action));
    }),

  // 认输（fighting 中个人退出，视为阵亡观战）
  abandon: publicQuery
    .input(z.object({ token: z.string().min(1).max(128) }))
    .mutation(async ({ input }) => {
      const username = await auth(input.token);
      await run(() => abandonRaid(username));
      return { success: true };
    }),

  // 状态轮询：waiting 3s / fighting 2s；afterSeq 增量拉播报
  state: publicQuery
    .input(z.object({
      token: z.string().min(1).max(128),
      afterSeq: z.number().int().min(0).default(0),
    }))
    .query(async ({ input }) => {
      const username = await auth(input.token);
      return getRaidState(username, input.afterSeq);
    }),
});
