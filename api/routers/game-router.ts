import { z } from "zod";
import { createRouter, publicQuery } from "../middleware";
import {
  getClasses, getClassById, getTierRules, getSkillsByClass,
  getEnemiesByFamily, getBossByFamily, getRoomTypes,
  getThemeByLayer, getConsumables, getQualities,
  getElementMultiplier, getEnemyById,
  getItems, getEquipmentSets, getSkills, getGlobalConfig, getSkillMasteryConfig,
  getRegionChaosMods, getRegions, getConfigSync,
} from "../services/config-service";
import { generateDungeon, getRoomDirections, generateEncounter, rollChaosLayer } from "../services/mapgen-service";
import { createLootVoucher } from "../services/loot-voucher-service";
import { genLawfulRooms, LAWFUL_MAX_LAYER, isBossLayer } from "../services/lawful-service";
import { genRiftStage, getDailyModifiers, RIFT_STAGES } from "../services/daily-service";
import { resolveCombat } from "../services/combat-service";
import {
  offlineStart, offlineHeartbeat, offlineStop, offlineStatus, offlineSettle, offlineMasteryCasts,
  OFFLINE_BASE_HOURS,
} from "../services/offline-service";

const offlinePlayerSchema = z.object({
  level: z.number(), hp: z.number(), maxHp: z.number(),
  mp: z.number(), maxMp: z.number(),
  atk: z.number(), def: z.number(), mag: z.number(), mdef: z.number(),
  agi: z.number(), luk: z.number(), con: z.number(), wil: z.number(),
  skills: z.array(z.string()).optional(),
});

type OfflinePlayer = z.infer<typeof offlinePlayerSchema>;

/** 离线模拟优先使用服务端重算的角色属性（防客户端伪造快照） */
async function serverSnapshot(playerName: string, fallback: OfflinePlayer, token?: string): Promise<OfflinePlayer> {
  if (!token) return fallback;
  try {
    const { requireAccount } = await import("../services/auth-service");
    const username = await requireAccount(token);
    if (username.toLowerCase() !== playerName.toLowerCase()) return fallback;
    const { computeCharacterSnapshot } = await import("../services/character-service");
    const snap = await computeCharacterSnapshot(username);
    if (!snap) return fallback;
    const sp = snap.player as unknown as Record<string, number>;
    return {
      level: snap.level, hp: sp.hp, maxHp: sp.maxHp, mp: sp.mp, maxMp: sp.maxMp,
      atk: sp.atk, def: sp.def, mag: sp.mag, mdef: sp.mdef,
      agi: sp.agi, luk: sp.luk, con: sp.con ?? 0, wil: sp.wil ?? 0,
      skills: (snap.player as unknown as { skills?: string[] }).skills || [],
    };
  } catch {
    return fallback;
  }
}

export const gameRouter = createRouter({
  // ─── Config APIs ───
  getClasses: publicQuery.query(() => {
    return getClasses().map((c) => ({
      id: c.id,
      name: c.name,
      role: c.role,
      difficulty: (c as unknown as Record<string, string>).difficulty || "中等",
      description: c.description,
      baseStats: c.baseStats,
      tiers: c.tiers ?? [],
    }));
  }),

  getTierRules: publicQuery.query(() => {
    return getTierRules();
  }),

  /** 技能熟练度配置（升级曲线 / 每级成长），供技能面板进度条使用 */
  getSkillMastery: publicQuery.query(() => getSkillMasteryConfig()),

  /** 装备穿戴要求惩罚规则（配表：global.json equipment） */
  getEquipRules: publicQuery.query(() => {
    const g = getGlobalConfig() as { equipment?: { penaltyPerLevelPct?: number; penaltyMinPct?: number } };
    return {
      penaltyPerLevelPct: g.equipment?.penaltyPerLevelPct ?? 3,
      penaltyMinPct: g.equipment?.penaltyMinPct ?? 30,
    };
  }),

  getClassDetail: publicQuery
    .input(z.object({ classId: z.string() }))
    .query(({ input }) => {
      const cls = getClassById(input.classId);
      if (!cls) return null;
      const skills = getSkillsByClass(input.classId);
      return { ...cls, skills: skills.map((s) => ({ id: s.id, name: s.name, type: s.type, description: s.description })) };
    }),

  getRoomTypes: publicQuery.query(() => getRoomTypes()),

  getConsumables: publicQuery.query(() => getConsumables()),

  // ─── 目录 API：总物品表 / 套装 / 技能表 ───
  getItemCatalog: publicQuery.query(() => getItems()),

  getEquipmentSets: publicQuery.query(() => getEquipmentSets()),

  getSkillCatalog: publicQuery.query(() =>
    getSkills().map((s) => ({
      id: s.id, name: s.name, classId: s.classId, type: s.type,
      element: s.element, mpCost: s.mpCost, cooldown: s.cooldown,
      description: s.description,
      // 技能行为分类（自动战斗 AI 用）：heal=治疗 buff=自身增益 dot=持续伤害 debuff=削弱敌方 damage=直接伤害
      kind: ((): string => {
        const e = (s as { effect?: Record<string, unknown> }).effect || {};
        if (e.heal) return "heal";
        if (e.dotDamage) return "dot";
        if (e.atkBuff || e.defBuff || e.magMultiplier || e.defMultiplier || e.critChanceBuff || e.dodgeBuff || e.shield) return "buff";
        if (e.atkDebuff || e.defDebuff) return "debuff";
        if (e.damage) return "damage";
        return "other";
      })(),
      learnable: !!s.learnable,
      learnLevel: s.learnLevel ?? null,
      learnCost: s.learnCost ?? null,
    }))
  ),

  // ─── Dungeon APIs ───
  // 守序深渊：生成某层的 3 选 1 房间（Boss 层仅 Boss 房）
  lawfulRooms: publicQuery
    .input(z.object({
      layer: z.number().min(1).max(LAWFUL_MAX_LAYER),
      classId: z.string().default("warrior"),
      seed: z.number().default(() => Date.now()),
    }))
    .query(({ input }) => {
      return {
        layer: input.layer,
        maxLayer: LAWFUL_MAX_LAYER,
        isBossLayer: isBossLayer(input.layer),
        rooms: genLawfulRooms(input.layer, input.classId, input.seed),
      };
    }),

  // 每日秘境：按日期种子生成某阶段的战斗（含当日词缀）
  dailyRift: publicQuery
    .input(z.object({
      date: z.string(),
      classId: z.string().default("warrior"),
      level: z.number().min(1).max(100).default(1),
      stage: z.number().min(1).max(RIFT_STAGES),
    }))
    .query(({ input }) => {
      return {
        stage: input.stage,
        maxStage: RIFT_STAGES,
        modifiers: getDailyModifiers(input.date),
        ...genRiftStage(input.date, input.classId, input.level, input.stage),
      };
    }),

  // 混乱深渊·随机遇敌（波次模式）：Boss 1%，满 100 波必出 Boss
  randomEncounter: publicQuery
    .input(z.object({
      layer: z.number().min(1).max(999999),
      wavesSinceBoss: z.number().min(0).max(999).default(0),
      token: z.string().max(128).optional(),
    }))
    .mutation(async ({ input }) => {
      // 混乱深渊强度随机：每次遭遇在 1..当前层 间随机抽取强度层级
      const effLayer = rollChaosLayer(input.layer);
      // 地区加成（黎明要塞）：怪物强度 ×N、房间掉落 ×N
      let mods: ReturnType<typeof getRegionChaosMods> = null;
      if (input.token) {
        try {
          const { requireAccount } = await import("../services/auth-service");
          const username = await requireAccount(input.token);
          const { loadState } = await import("../services/char-state-service");
          const rec = await loadState(username);
          mods = getRegionChaosMods((rec?.state?.player as Record<string, unknown> | undefined)?.location as string | undefined);
        } catch { /* 未登录无加成 */ }
      }
      const enc = generateEncounter({ layer: effLayer, wavesSinceBoss: input.wavesSinceBoss, dropMult: mods?.dropMult });
      if (mods && mods.strengthMult !== 1) {
        for (const e of enc.enemies) {
          const m = mods.strengthMult;
          e.hp = Math.max(1, Math.round(e.hp * m));
          e.maxHp = Math.max(e.hp, Math.round((e.maxHp || e.hp) * m));
          e.atk = Math.max(1, Math.round(e.atk * m));
          e.def = Math.max(0, Math.round(e.def * m));
        }
      }
      // 掉落凭证：战利品由服务端暂存，领取时入库，防止客户端伪造掉落
      let lootVoucher: string | undefined;
      if (enc.loot && enc.loot.length > 0 && input.token) {
        try {
          const { requireAccount } = await import("../services/auth-service");
          const username = await requireAccount(input.token);
          lootVoucher = await createLootVoucher(username, enc.loot as never);
        } catch { /* 未登录则不掉落 */ }
      }
      return { ...enc, layer: effLayer, lootVoucher };
    }),

  generateDungeon: publicQuery
    .input(z.object({
      globalSeed: z.string().default("default"),
      layer: z.number().min(1).max(999999),
      x: z.number().default(0),
      y: z.number().default(0),
    }))
    .mutation(({ input }) => {
      const dungeon = generateDungeon({ globalSeed: input.globalSeed, layer: input.layer, x: input.x, y: input.y });
      return {
        seed: dungeon.seed,
        layer: dungeon.layer,
        theme: dungeon.theme,
        roomCount: dungeon.rooms.length,
        rooms: dungeon.rooms.map((r) => ({
          id: r.id,
          type: r.type,
          x: r.x,
          y: r.y,
          connections: r.connections,
          isEntrance: r.isEntrance,
          isExit: r.isExit,
          hasEnemies: !!r.enemies?.length,
          hasLoot: !!r.loot?.length,
        })),
        entranceRoomId: dungeon.entranceId,
        bossRoomId: dungeon.bossRoomId,
      };
    }),

  enterRoom: publicQuery
    .input(z.object({
      globalSeed: z.string().default("default"),
      layer: z.number(),
      x: z.number(),
      y: z.number(),
      roomId: z.number(),
    }))
    .mutation(({ input }) => {
      const dungeon = generateDungeon({ globalSeed: input.globalSeed, layer: input.layer, x: input.x, y: input.y });
      const room = dungeon.rooms.find((r) => r.id === input.roomId);
      if (!room) return null;

      const theme = getThemeByLayer(input.layer);
      const directions = getRoomDirections(dungeon.rooms, input.roomId);

      // Enemies: full stats from mapgen (already scaled by layer)
      const enemies = (room.enemies || []).map((e) => ({
        id: e.id, name: e.name, hp: e.hp, maxHp: e.maxHp,
        mp: e.mp, maxMp: e.maxMp, atk: e.atk, def: e.def,
        mag: e.mag, mdef: e.mdef, agi: e.agi, luk: e.luk,
        skills: e.skills, element: e.element, aiType: e.aiType,
        dropTable: e.dropTable,
      }));

      return {
        roomId: room.id,
        type: room.type,
        themeName: theme?.name || "未知地牢",
        themeDescription: theme?.description || "",
        directions,
        enemies,
        loot: room.loot || [],
        isEntrance: room.isEntrance,
        isExit: room.isExit,
      };
    }),

  // ─── Combat API ───
  combatTurn: publicQuery
    .input(z.object({
      player: z.object({
        id: z.string(), name: z.string(), hp: z.number(), maxHp: z.number(),
        mp: z.number(), maxMp: z.number(), atk: z.number(), def: z.number(),
        mag: z.number(), mdef: z.number(), agi: z.number(), luk: z.number(),
        con: z.number().optional(), wil: z.number().optional(),
        skills: z.array(z.string()), element: z.string().default("none"),
        statuses: z.array(z.object({ id: z.string(), name: z.string(), kind: z.string(), turns: z.number() })).optional(),
        mods: z.object({
          atkPct: z.number().optional(), defPct: z.number().optional(),
          magPct: z.number().optional(), mdefPct: z.number().optional(),
          critRate: z.number().optional(), critDmg: z.number().optional(),
          lifesteal: z.number().optional(), reflect: z.number().optional(),
          elemDmg: z.number().optional(), physRes: z.number().optional(), magRes: z.number().optional(),
        }).optional(),
      }),
      enemies: z.array(z.object({
        id: z.string(), uid: z.string().optional(), name: z.string(), hp: z.number(), maxHp: z.number(),
        mp: z.number(), maxMp: z.number(), atk: z.number(), def: z.number(),
        mag: z.number(), mdef: z.number(), agi: z.number(), luk: z.number(),
        con: z.number().optional(), wil: z.number().optional(),
        skills: z.array(z.string()), element: z.string(), aiType: z.string().optional(),
        statuses: z.array(z.object({ id: z.string(), name: z.string(), kind: z.string(), turns: z.number() })).optional(),
      })),
      action: z.object({
        type: z.enum(["attack", "skill", "item", "defend", "flee"]),
        targetId: z.string().optional(),
        skillId: z.string().optional(),
        itemId: z.string().optional(),
      }),
      turnSeed: z.number(),
      layer: z.number().optional(),
      enemyDropTables: z.array(z.object({
        enemyId: z.string(),
        dropTable: z.array(z.object({
          itemId: z.string(), name: z.string(), type: z.string(),
          chance: z.number(), quantityMin: z.number(), quantityMax: z.number(),
          quality: z.string(), minLayer: z.number().optional(),
        })).nullish(),
      })).optional(),
    }))
    .mutation(({ input }) => {
      const castStatuses = (list?: Array<{ id: string; name: string; kind: string; turns: number }>) =>
        list?.map((s) => ({ ...s, kind: s.kind as "physical" | "mental" }));
      const { logs, player, enemies, ended, victory, fled, drops } = resolveCombat(
        { ...input.player, statuses: castStatuses(input.player.statuses), isPlayer: true },
        input.enemies.map((e) => ({ ...e, statuses: castStatuses(e.statuses), isPlayer: false })),
        input.action,
        input.turnSeed,
        {
          layer: input.layer,
          enemyDropTables: input.enemyDropTables,
        }
      );

      return {
        logs,
        player: { hp: player.hp, mp: player.mp, maxHp: player.maxHp, maxMp: player.maxMp, statuses: player.statuses || [] },
        enemies: enemies.map((e) => ({
          id: e.id, uid: e.uid, name: e.name, hp: e.hp, maxHp: e.maxHp,
          mp: e.mp, maxMp: e.maxMp, atk: e.atk, def: e.def,
          mag: e.mag, mdef: e.mdef, agi: e.agi, luk: e.luk,
          skills: e.skills, element: e.element, aiType: e.aiType,
          statuses: e.statuses || [],
          dead: e.hp <= 0,
        })),
        ended,
        victory,
        fled,
        drops,
      };
    }),

  // ─── 地区旅行（深渊镇 ↔ 黎明要塞，影响混乱深渊） ───
  regions: publicQuery.query(() => ({
    cooldownSec: (getConfigSync("regions") as { travelCooldownSec?: number }).travelCooldownSec ?? 600,
    list: getRegions().map((r) => ({ id: r.id, name: r.name, desc: r.desc, chaosMods: r.chaosMods })),
  })),

  travel: publicQuery
    .input(z.object({ token: z.string().min(1).max(128), location: z.string().min(1).max(32) }))
    .mutation(async ({ input }) => {
      const { requireAccount } = await import("../services/auth-service");
      const { loadState, writeState } = await import("../services/char-state-service");
      const username = await requireAccount(input.token);
      const region = getRegions().find((r) => r.id === input.location);
      if (!region) throw new Error("目的地不存在");
      const rec = await loadState(username);
      if (!rec?.state?.player) throw new Error("角色不存在");
      const s = rec.state as Record<string, any>;
      if (s.player.location === region.id) return { ok: true, location: region.id, state: s, version: rec.version };
      // 离线探索进行中禁止远行（挂机按开启时地区结算，中途换图会产生歧义）
      if (offlineStatus(username).active) throw new Error("离线探索进行中，无法远行（请先结束离线探索）");
      // 旅行冷却（配表 regions.travelCooldownSec）
      const cdSec = (getConfigSync("regions") as { travelCooldownSec?: number }).travelCooldownSec ?? 600;
      const last = (s.player.lastTravelAt as number) || 0;
      const remainMs = last + cdSec * 1000 - Date.now();
      if (remainMs > 0) {
        const mm = Math.floor(remainMs / 60000);
        const ss = Math.ceil((remainMs % 60000) / 1000);
        throw new Error(`远行疲惫，还需等待 ${mm > 0 ? `${mm} 分 ` : ""}${ss} 秒`);
      }
      s.player.location = region.id;
      s.player.lastTravelAt = Date.now();
      const version = await writeState(username, s);
      const { logOp } = await import("../services/oplog-service");
      logOp(username, "travel", true, `前往 ${region.name}`, version);
      return { ok: true, location: region.id, state: s, version };
    }),

  // ─── 离线挂机探索 ───
  offlineStart: publicQuery
    .input(z.object({ playerName: z.string(), player: offlinePlayerSchema, layer: z.number(), token: z.string().optional() }))
    .mutation(async ({ input }) => {
      // 开新会话前：若旧会话心跳已超时（玩家上次下线），先结算离线收益——
      // 否则浏览器恢复到探索页自动续战时会话被覆盖，离线时间窗永久丢失
      let settled: unknown = null;
      let offlineLayer: number | null = null;
      let location: string | undefined;
      if (input.token) {
        try {
          const { requireAccount } = await import("../services/auth-service");
          const username = await requireAccount(input.token);
          if (username.toLowerCase() === input.playerName.toLowerCase()) {
            const r = offlineSettle(input.playerName);
            if (r.settled && r.rooms > 0) settled = await applyOfflineRewards(username, r);
            // 离线挂机是独立战斗线：用自己的层数进度（offlineLayer），与在线探索互不干扰。
            // 首次开启时从当前最深抵达（maxLayer）起步，之后独立推进。
            const { loadState } = await import("../services/char-state-service");
            const rec = await loadState(username);
            const p = rec?.state?.player as Record<string, unknown> | undefined;
            offlineLayer = (p?.offlineLayer as number) || (p?.maxLayer as number) || input.layer;
            location = (p?.location as string) || undefined;
          }
        } catch { /* 结算失败不阻塞开新会话 */ }
      }
      offlineStart(input.playerName, await serverSnapshot(input.playerName, input.player, input.token), offlineLayer ?? input.layer, location);
      return { ok: true, maxHours: OFFLINE_BASE_HOURS, settled, layer: offlineLayer ?? input.layer };
    }),

  offlineHeartbeat: publicQuery
    .input(z.object({ playerName: z.string(), player: offlinePlayerSchema, layer: z.number(), token: z.string().optional() }))
    .mutation(async ({ input }) => {
      // 心跳只刷新存活时间；快照在「离线探索」开启时锁定，装备/技能变更不影响挂机模拟
      offlineHeartbeat(input.playerName);
      return { ok: true };
    }),

  offlineStop: publicQuery
    .input(z.object({ playerName: z.string() }))
    .mutation(({ input }) => {
      offlineStop(input.playerName);
      return { ok: true };
    }),

  offlineStatus: publicQuery
    .input(z.object({ playerName: z.string() }))
    .query(({ input }) => ({
      ...offlineStatus(input.playerName),
      maxHours: OFFLINE_BASE_HOURS,
    })),

  offlineSettle: publicQuery
    .input(z.object({ playerName: z.string(), token: z.string().optional(), requireCap: z.boolean().optional() }))
    .mutation(async ({ input }) => {
      const r = offlineSettle(input.playerName, input.requireCap === true);
      if (!r.settled || r.rooms <= 0 || !input.token) return r;
      // 奖励由服务端直接写入存档（服务器是唯一存档写入方）
      try {
        const { requireAccount } = await import("../services/auth-service");
        const username = await requireAccount(input.token);
        if (username.toLowerCase() !== input.playerName.toLowerCase()) return r;
        return (await applyOfflineRewards(username, r)) ?? r;
      } catch { /* 存档写入失败时仍返回结算摘要 */ }
      return r;
    }),
});

/** 离线收益写入存档：经验/金币/钻石/掉落/任务计数（offlineSettle 与 offlineStart 前置结算共用） */
async function applyOfflineRewards(username: string, r: ReturnType<typeof offlineSettle>) {
  try {
    const { loadState, writeState, addItemToInventory, serverUid } = await import("../services/char-state-service");
    const { gainExp, applyRecompute } = await import("../services/character-service");
    const { ensureTaskState, disassembleGold, shouldAutoDisassembleServer } = await import("../services/char-ops-service");
    const rec = await loadState(username);
    if (!rec || !rec.state.player) return null;
    const s = rec.state as any;
    const p = s.player;
    const ups = gainExp(p, r.exp);
    p.gold = (p.gold || 0) + r.gold;
    p.diamonds = (p.diamonds || 0) + r.diamonds;
    let disGold = 0;
    let kept = 0;
    s.inventory = s.inventory || [];
    for (const it of r.items) {
      const item = {
        uid: serverUid('offline'), id: it.itemId, name: it.name, type: it.type,
        quality: it.quality, quantity: it.quantity, slot: it.slot,
        stats: it.stats, affixes: it.affixes, setId: it.setId, setTier: it.setTier, value: it.value,
      };
      if (shouldAutoDisassembleServer(item, s.settings)) {
        disGold += disassembleGold(item) * it.quantity;
      } else {
        s.inventory = addItemToInventory(s.inventory, item);
        kept += it.quantity;
      }
    }
    p.gold += disGold;
    // 离线挂机是独立战斗线：只推进自己的 offlineLayer，不影响在线探索的 maxLayer
    if (r.finalLayer > ((p.offlineLayer as number) || 0)) p.offlineLayer = r.finalLayer;
    // 技能熟练度：离线挂机按开启时的技能配置与击杀数折算施放次数
    const { applyMastery } = await import("../services/battle-settle-service");
    const masteryUps = applyMastery(p, offlineMasteryCasts(r.skills, r.kills), r.finalLayer);
    const ts = ensureTaskState(s);
    ts.daily.rooms += r.rooms; ts.totals.rooms += r.rooms;
    ts.daily.kills += r.kills; ts.totals.kills += r.kills;
    ts.daily.bossKills += r.bossKills; ts.totals.bossKills += r.bossKills;
    if (ups > 0 || r.rooms > 0) applyRecompute(p, s.equipment || {}, s.talents || {});
    const version = await writeState(username, s);
    const { logOp } = await import("../services/oplog-service");
    logOp(username, "offline_settle", true,
      `离线结算：${r.rooms}房间 击杀${r.kills} 经验+${r.exp} 金币+${r.gold + disGold} 钻石+${r.diamonds} 第${r.startLayer}→${r.finalLayer}层${masteryUps.length ? ` 熟练度提升×${masteryUps.length}` : ""}`, version);
    return { ...r, disassembledGold: disGold, keptCount: kept, masteryUps, state: s, version };
  } catch { return null; }
}
