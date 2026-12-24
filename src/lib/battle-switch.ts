/** 战斗切换与战斗快照工具 */
import { useGameStore, getPlayerMods } from '@/stores/gameStore'

export const MODE_NAMES: Record<string, string> = {
  explore: '混乱深渊', lawful: '守序深渊', rift: '每日秘境', weekly: '每周挑战', combat: '决斗场',
}

/**
 * 进入新战斗前调用：混乱深渊（explore）是后台挂机线，不占战斗名额——
 * 从混乱深渊切换到其他玩法、或从其他玩法切回混乱深渊，都直接放行不弹确认；
 * 其余玩法之间的切换仍弹确认框（旧循环每回合检查 battleMode，发现易主即自行退出）。
 * 返回是否可以开始新战斗。
 */
export function confirmSwitchBattle(target: 'explore' | 'lawful' | 'rift' | 'weekly' | 'combat'): boolean {
  const gs = useGameStore.getState()
  const cur = gs.battleMode
  const busy = gs.inCombat || gs.isAutoExploring
  if (!busy || cur === target) return true
  // 残留的持久化状态（如刷新后 isAutoExploring 仍为 true 但 battleMode 已丢失）：
  // 直接清理旧战斗标记并放行，否则旧探索循环会继续清掉新战斗的敌人
  if (!cur) {
    useGameStore.setState({ isAutoExploring: false, lawfulInBattle: false, riftInBattle: false, inCombat: false, lockedBuild: null, freshBuildPending: true })
    return true
  }
  // 混乱深渊是后台挂机线：与其他玩法并行存在，切换无需确认、不打断
  if (cur === 'explore') {
    useGameStore.setState({ battleMode: target, lockedBuild: null, freshBuildPending: true })
    return true
  }
  if (target === 'explore') return true
  if (!window.confirm(`当前正在「${MODE_NAMES[cur]}」战斗中，是否结束它并切换为「${MODE_NAMES[target]}」？`)) return false
  useGameStore.setState({ isAutoExploring: false, lawfulInBattle: false, riftInBattle: false, battleMode: target, lockedBuild: null, freshBuildPending: true })
  return true
}

/**
 * 战斗开始时的属性快照：战斗中更换装备/技能/天赋不影响当前战斗，
 * 暂停或切换战斗后，下一场战斗才使用新配置。
 */
export function snapshotBattleStats() {
  const gs = useGameStore.getState()
  const p = gs.player!
  // 构筑锁定：战斗会话期间一律使用开战时冻结的属性/技能/修正，
  // 会话内的换装、调技能、改天赋要等停止战斗或切换玩法后才生效
  const lk = gs.lockedBuild
  const st = lk?.stats
  return {
    atk: st?.atk ?? p.atk, def: st?.def ?? p.def, mag: st?.mag ?? p.mag, mdef: st?.mdef ?? p.mdef,
    agi: st?.agi ?? p.agi, luk: st?.luk ?? p.luk,
    con: st?.con ?? p.con ?? 0, wil: st?.wil ?? p.wil ?? 0,
    maxHp: st?.maxHp ?? p.maxHp, maxMp: st?.maxMp ?? p.maxMp,
    skills: lk?.skills ?? p.skills, element: p.element || 'none',
    mods: lk?.mods ?? getPlayerMods().combat,
  }
}
export type BattleSnap = ReturnType<typeof snapshotBattleStats>

/** 当前战斗是否已被切换走（每回合开头检查）。battleMode 为 null（波次间隙）不算被切换；
 * 混乱深渊（explore）是后台挂机线，永不被"切换走"——它与其他玩法并行运行 */
export function battleHijacked(mode: string): boolean {
  if (mode === 'explore') return false
  const bm = useGameStore.getState().battleMode
  return bm !== null && bm !== mode
}

/** 战斗结束清理：只有自己仍是当前战斗时才清除状态，避免误清新战斗 */
export function releaseBattle(mode: 'explore' | 'lawful' | 'rift' | 'weekly' | 'combat') {
  const gs = useGameStore.getState()
  if (gs.battleMode === mode) {
    gs.setInCombat(false)
    gs.setBattleMode(null)
  }
}
