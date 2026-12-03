// 轻量国际化：中文原文作为 key，英文缺失时自动回落中文
// 语言选择存 localStorage（ad_lang），切换后全站即时生效
import { useSyncExternalStore } from 'react'

export type Lang = 'zh' | 'en'
const STORE_KEY = 'ad_lang'

let current: Lang = (typeof localStorage !== 'undefined' && localStorage.getItem(STORE_KEY) === 'en') ? 'en' : 'zh'
const listeners = new Set<() => void>()

export function getLang(): Lang { return current }

export function setLang(lang: Lang) {
  current = lang
  try { localStorage.setItem(STORE_KEY, lang) } catch { /* ignore */ }
  listeners.forEach((fn) => fn())
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function useLang(): Lang {
  return useSyncExternalStore(subscribe, () => current)
}

// ─── 词典：key 为中文原文 ───
const EN: Record<string, string> = {
  // 导航
  '主页': 'Home',
  '深渊探索': 'Abyss',
  '混乱深渊': 'Chaos Abyss',
  '守序深渊': 'Lawful Abyss',
  '每日秘境': 'Daily Rift',
  '每周挑战': 'Weekly Boss',
  '天赋': 'Talents',
  '角色': 'Character',
  '背包': 'Inventory',
  '铁匠铺': 'Blacksmith',
  '商店': 'Shop',
  '生还者墟市': 'Survivor Market',
  '生还者墟市即将开放': 'The Survivor Market is coming soon',
  '幸存者们在此交换装备与物资。交易行、寄售与竞拍功能正在筹备中，敬请期待。': 'Survivors trade gear and supplies here. Trading, consignment, and auctions are in preparation — stay tuned.',
  '任务': 'Tasks',
  '排行': 'Ranking',
  '聊天': 'Chat',
  '邮箱': 'Mail',
  '设置': 'Settings',
  '退出': 'Quit',
  '退出登录': 'Log Out',
  '更多': 'More',
  '更多功能': 'More Features',
  // 顶栏
  '金币': 'Gold',
  '钻石': 'Diamonds',
  '云端存档': 'Cloud Saved',
  '连接失败': 'Offline',
  '账号': 'Account',
  '深渊地城': 'Abyss Dungeon',
  '与服务器连接失败（请刷新重试）': 'Server connection failed (please refresh)',
  '角色数据实时保存在服务器': 'Character data is saved to the server in real time',
  // 状态
  '战斗中 · 混乱深渊第 {n} 层深处': 'In battle · Chaos Abyss floor {n}',
  '正在深渊中探索……': 'Exploring the abyss…',
  '休整中。去深渊战斗，或在镇上打理装备。': 'Resting. Fight in the abyss, or manage gear in town.',
  // 门禁 / 错误
  '网络连接失败': 'Connection Failed',
  '无法连接游戏服务器，本游戏需要全程联网': 'Cannot reach the game server. This game requires an online connection.',
  '重新连接': 'Reconnect',
  '正在连接服务器……': 'Connecting to server…',
  '与游戏服务器的连接已中断（角色数据安全保存在服务器，不会丢失）': 'Connection lost (your character data is safe on the server)',
  // 登录页
  '登录': 'Log In',
  '注册': 'Register',
  '用户名': 'Username',
  '密码': 'Password',
  '确认密码': 'Confirm Password',
  '登录中……': 'Logging in…',
  '注册中……': 'Registering…',
  '已有账号？去登录': 'Have an account? Log in',
  '没有账号？去注册': 'No account? Register',
  '请输入用户名和密码': 'Please enter username and password',
  '两次输入的密码不一致': 'Passwords do not match',
  '欢迎来到深渊地城': 'Welcome to Abyss Dungeon',
  '一款克苏鲁题材的放置地牢探险游戏': 'A Cthulhu-themed idle dungeon crawler',
  '请输入用户名': 'Enter username',
  '请输入密码': 'Enter password',
  '用户名需 2-16 位': 'Username must be 2-16 characters',
  '用户名只能包含字母、数字、下划线': 'Username: letters, digits and underscore only',
  '密码需 8-32 位': 'Password must be 8-32 characters',
  '注册成功，请登录': 'Registered! Please log in',
  '2-16位字母/数字/下划线': '2-16 letters/digits/_',
  '8-32位密码': '8-32 character password',
  '再次输入密码': 'Re-enter password',
  '处理中...': 'Processing...',
  '进入深渊': 'Enter the Abyss',
  '创建角色': 'Create Character',
  '网络错误，请稍后再试': 'Network error, please try again later',
  // ─── 天赋页 ───
  '天赋树': 'Talent Tree',
  '可用天赋点': 'Available Points',
  '（每级 +1，当前 Lv.{lv}）': '(+1 per level, now Lv.{lv})',
  '洗点 {n} 金': 'Respec {n}g',
  '战斗中无法修改天赋': 'Cannot change talents in battle',
  '当前加成：': 'Current Bonuses:',
  '已投入 {n} 点': '{n} pts spent',
  '重置全部天赋需要 {n} 金币，确定洗点？': 'Respec all talents for {n} gold?',
  '请先在角色面板创建角色': 'Please create a character first',
  // 天赋分支
  '狂战': 'Berserk', '铁壁': 'Guard', '战意': 'Warcry',
  '元素': 'Element', '秘法': 'Arcane', '启迪': 'Wisdom',
  '致命': 'Lethal', '幻影': 'Phantom', '猎手': 'Hunter',
  '神射': 'Marksman', '生存': 'Survival', '追踪': 'Tracker',
  '神圣': 'Holy', '庇佑': 'Blessing', '恩惠': 'Grace',
  '毁灭': 'Ruin', '诅咒': 'Curse', '汲取': 'Drain',
  // ─── 角色页 ───
  '冒险者': 'Adventurer',
  '未选择职业': 'No class selected',
  '切换职业': 'Switch Class',
  '选择职业': 'Choose Class',
  '+ 创建': '+ Create',
  '点击上方职业创建角色（首次免费）': 'Click a class above to create (first is free)',
  '切换冷却中，还需 {n} 秒': 'Switch cooldown: {n}s left',
  '战斗中无法切换': 'Cannot switch in battle',
  '点击已有职业可切换，点击新职业可创建': 'Click a saved class to switch, or a new class to create',
  '战斗中 · 面板为开战时属性，换装将于下一场战斗生效': 'In battle · stats are from battle start; gear changes apply next battle',
  '战斗会话中 · 当前战斗按开战时构筑结算，换装/技能/天赋将在停止战斗或切换玩法后生效': 'Battle session · current battles use the starting build; gear/skill/talent changes apply after stopping or switching modes',
  '战斗会话中 · 天赋修改已保存，将在停止战斗或切换玩法后生效': 'Battle session · talent changes saved; they apply after stopping or switching modes',
  '已更换装备 · 当前战斗仍按开战时构筑结算，停止战斗或切换玩法后生效': 'Gear changed · current battle still uses the starting build; applies after stopping or switching modes',
  '已卸下装备 · 当前战斗仍按开战时构筑结算，停止战斗或切换玩法后生效': 'Gear removed · current battle still uses the starting build; applies after stopping or switching modes',
  '属性': 'Stats', '技能': 'Skills', '装备': 'Gear', '等阶': 'Tier', '觉醒': 'Awaken',
  '请先创建角色': 'Create a character first',
  // 属性名
  '生命值': 'HP', '法力值': 'MP', '攻击力': 'ATK', '防御力': 'DEF',
  '魔法力': 'MAG', '魔防': 'MDEF', '敏捷': 'AGI', '幸运': 'LUK',
  '体质': 'CON', '意志': 'WIL',
  // 装备槽
  '武器': 'Weapon', '头盔': 'Helmet', '胸甲': 'Armor',
  '护腿': 'Leggings', '靴子': 'Boots', '项链': 'Necklace',
  '戒指': 'Ring', '副武器': 'Off-hand',
  // 派生/词条
  '物理异常抵抗': 'Physical Ailment Resist',
  '精神异常抵抗': 'Mental Ailment Resist',
  '战斗回复': 'Combat Regen',
  '附加防御': 'Bonus Defense',
  '体质 / 意志 派生效果': 'CON / WIL Derived Effects',
  '体质：生命上限/物防/回血/物理抗性（战士主加）· 意志：魔防/回蓝/精神抗性（法师、牧师主加）': 'CON: max HP/DEF/HP regen/phys resist (warrior) · WIL: MDEF/MP regen/mental resist (mage, priest)',
  '装备词条汇总（全身已装备）': 'Equipment Affix Summary (all equipped)',
  '百分比属性（战斗中生效的实际值）': 'Percentage Stats (effective in battle)',
  '{name}（词条 +{n}%）': '{name} (affix +{n}%)',
  '战斗特效': 'Combat Effects',
  '收益加成': 'Gain Bonuses',
  '暴击率': 'Crit Rate', '暴击伤害': 'Crit Damage', '连击率': 'Combo Rate', '吸血': 'Lifesteal',
  '反伤': 'Reflect', '附加元素伤害': 'Bonus Elemental Damage',
  '物理异常抗性（词条）': 'Phys Resist (affix)', '精神异常抗性（词条）': 'Mental Resist (affix)',
  '经验获取': 'EXP Gain', '金币获取': 'Gold Gain', '击杀回血': 'Heal on Kill', '击杀回蓝': 'MP on Kill',
  // 技能
  '已掌握技能（{n}）· 按顺序自动释放': 'Learned Skills ({n}) · auto-cast in order',
  '尚未掌握任何技能': 'No skills learned yet',
  '主动': 'Active', '被动': 'Passive', '终极': 'Ultimate',
  ' · 冷却 {n} 回合': ' · CD {n} turns',
  '可学习技能（消耗金币）': 'Learnable Skills (costs gold)',
  '已学会全部可学习技能': 'All learnable skills learned',
  'Lv.{n} 可学': 'Lv.{n} required',
  // 装备标签
  '未装备': 'Empty',
  '解锁 {n}%': '{n}% unlocked',
  '（原+{v}）': '(was +{v})',
  // 装备属性弹窗
  '随机词条': 'Affixes',
  '套装效果': 'Set Bonus',
  '件': 'pc',
  '（原 +{v}）': '(was +{v})',
  '等阶不足：{t} 阶装备 / 当前等阶 {c}，基础属性仅解锁 {n}%（括号内为原属性）': 'Tier too low: tier-{t} gear / your tier {c}, base stats only {n}% unlocked (original in brackets)',
  // 属性说明弹窗
  '数值构成': 'Stat Breakdown',
  '基础（职业·成长·等阶·觉醒）': 'Base (class · growth · tier · awakening)',
  '装备加成': 'Equipment',
  '套装加成': 'Set Bonus',
  '合计': 'Total',
  '词条/天赋百分比': 'Affix/Talent %',
  '战斗实际': 'Effective in combat',
  '当前派生效果': 'Derived Effects',
  '每回合回血': 'HP regen / turn',
  '每回合回蓝': 'MP regen / turn',
  '附加物防': 'Bonus DEF',
  '附加魔防': 'Bonus MDEF',
  '职业初始': 'Class Base',
  '觉醒继承': 'Awakening Inheritance',
  '等级成长（Lv.{n}）': 'Level Growth (Lv.{n})',
  '等阶奖励（{n}阶）': 'Tier Rewards (Tier {n})',
  '物理异常抵抗 · 针对以下异常': 'Physical Ailment Resist · covers',
  '精神异常抵抗 · 针对以下异常': 'Mental Ailment Resist · covers',
  '抵抗方式：异常施加概率 ×（1 − 抵抗%），上限 60%。体质/意志与装备词条抗性叠加。': 'How it works: apply chance × (1 − resist%), cap 60%. CON/WIL stacks with gear affix resist.',
  // 异常状态（名称/效果/来源）
  '流血': 'Bleed', '中毒': 'Poison', '眩晕': 'Stun', '减速': 'Slow', '致残': 'Cripple',
  '沉默': 'Silence', '恐惧': 'Fear', '魅惑': 'Charm', '诅咒': 'Curse', '混乱': 'Confusion',
  '每回合损失 3% 最大生命': 'Lose 3% max HP per turn',
  '每回合损失 2.5% 最大生命': 'Lose 2.5% max HP per turn',
  '无法行动': 'Cannot act',
  '敏捷减半（影响闪避与出手顺序）': 'AGI halved (affects dodge & turn order)',
  '攻击力 -30%': 'ATK -30%',
  '无法释放技能': 'Cannot cast skills',
  '50% 概率无法行动': '50% chance to lose the turn',
  '攻击力与魔法力 -20%': 'ATK & MAG -20%',
  '50% 概率攻击自己': '50% chance to hit self',
  '怪物：烈焰吐息、岩浆爆发': 'Monsters: Flame Breath, Magma Burst',
  '玩家：毒刃/毒箭/淬毒 · 怪物：毒牙撕咬、毒液飞溅': 'Players: Venom Blade/Poison Arrow/Envenom · Monsters: Poison Bite, Toxic Splash',
  '玩家：盾击/猛力冲锋/寒冰箭/冰封术 · 怪物：猛击/熔岩猛击/冰冻禁锢': 'Players: Shield Bash/Charge/Frost Bolt/Deep Freeze · Monsters: Smash, Lava Slam, Ice Prison',
  '玩家：陷阱 · 怪物：蛛网束缚/寒触/冰霜新星/暴风雪': 'Players: Trap · Monsters: Web Bind, Chill Touch, Frost Nova, Blizzard',
  '当前版本暂无技能施加（预留）': 'No skill inflicts this yet (reserved)',
  '怪物：幽灵之触/虚空尖啸/灰烬之云': 'Monsters: Ghost Touch, Void Shriek, Ash Cloud',
  '怪物：恐惧嚎叫、虚空低语': 'Monsters: Dread Howl, Void Whisper',
  '怪物：灵魂汲取/虚空之触/熵力场': 'Monsters: Soul Drain, Void Touch, Entropy Field',
  '怪物：精神撕裂': 'Monsters: Mind Rend',
  '怪物：碎骨重击（僵尸、黑曜石傀儡、矿脉巨像）': 'Monsters: Crushing Blow (Zombie, Obsidian Golem, Ore Colossus)',
  '怪物：魅惑之音（雪羽鹰身女妖、血族侍从、裂隙魅影）': 'Monsters: Alluring Voice (Snow Harpy, Vampire Spawn, Rift Phantom)',
  // 属性说明（详情文案）
  '受到攻击时扣除生命，归零即战败。战斗中可依靠体质回血、吸血、击杀回血恢复。': 'Taking hits reduces HP; at 0 you are defeated. Restore via CON regen, lifesteal, and kill-heal.',
  '释放技能需要消耗法力，法力不足时技能无法释放。意志提供每回合回蓝。': 'Skills cost MP and fail when MP is insufficient. WIL grants MP regen per turn.',
  '决定普通攻击与物理技能的伤害，受目标防御力减免。': 'Determines basic and physical skill damage, reduced by target DEF.',
  '降低受到的物理伤害。': 'Reduces physical damage taken.',
  '决定魔法技能的伤害与治疗技能的治疗量。': 'Determines magic skill damage and healing amount.',
  '降低受到的魔法伤害。': 'Reduces magic damage taken.',
  '每点 +0.3% 闪避率（上限 30%），并决定战斗中的出手顺序。': 'Each point: +0.3% dodge (cap 30%); also sets turn order in combat.',
  '每点 +0.2% 暴击率（上限 30%）、+1% 掉落数量、+2% 金币获取。': 'Each point: +0.2% crit rate (cap 30%), +1% drop amount, +2% gold gain.',
  '每点提供：+0.6% 物理异常抵抗（上限 60%）、+0.3 每回合回血、+0.2 附加物防。': 'Each point: +0.6% physical ailment resist (cap 60%), +0.3 HP regen/turn, +0.2 bonus DEF.',
  '每点提供：+0.6% 精神异常抵抗（上限 60%）、+0.5 每回合回蓝、+0.2 附加魔防。': 'Each point: +0.6% mental ailment resist (cap 60%), +0.5 MP regen/turn, +0.2 bonus MDEF.',
  // 等阶
  '当前等阶': 'Current Tier',
  '{n}阶': 'Tier {n}',
  '最深到达：第 {n} 层': 'Deepest: floor {n}',
  '进阶至 {n}阶': 'Advance to Tier {n}',
  '等级达到 Lv.{n}': 'Reach Lv.{n}',
  '当前 Lv.{n}': 'Now Lv.{n}',
  '探索到达第 {n} 层': 'Reach floor {n}',
  '当前第 {n} 层': 'Now floor {n}',
  '金币 ×{n}': 'Gold ×{n}',
  '当前 {n}': 'Now {n}',
  '进阶奖励（永久属性）': 'Advance Rewards (permanent stats)',
  '进 阶': 'Advance',
  '条件未满足': 'Requirements not met',
  '已达最高等阶': 'Max tier reached',
  '等阶之路': 'Tier Path',
  '已达成': 'Done', '当前': 'Current',
  '第{n}层': 'Floor {n}',
  // 觉醒
  '觉醒次数': 'Awakenings',
  '第 {n} 次觉醒': 'Awakening #{n}',
  '当前成长加成：+{n}%（每次觉醒永久 +20%）': 'Growth bonus: +{n}% (+20% per awakening, permanent)',
  '觉醒规则': 'Awakening Rules',
  '需要等级达到': 'Requires level',
  '觉醒后等级重置为 Lv.1，从头开始成长': 'Level resets to Lv.1 after awakening',
  '继承当前 15% 的基础属性（叠加在职业初始属性之上）': 'Inherit 15% of current base stats (added to class base)',
  '每次觉醒使升级成长': 'Each awakening boosts level-up growth by',
  '（永久，可叠加）': ' (permanent, stacks)',
  '本职业天赋将重置，天赋点全额返还': 'Class talents reset; all points refunded',
  '等阶、装备、背包、金币全部保留': 'Tier, gear, inventory and gold are kept',
  '继承预览（保留以下数值）': 'Inheritance Preview (kept values)',
  '确定要觉醒吗？\n\n等级将重置为 Lv.1，继承 15% 属性，成长率 +{n}%。\n本职业天赋将重置。装备与等阶保留。': 'Awaken now?\n\nLevel resets to Lv.1, inherit 15% stats, growth +{n}%.\nClass talents reset. Gear and tier are kept.',
  '战斗中无法觉醒': 'Cannot awaken in battle',
  '觉 醒（第 {n} 次）': 'Awaken (#{n})',
  '需要 Lv.100（当前 Lv.{n}）': 'Requires Lv.100 (now Lv.{n})',
  // 职业
  '战士': 'Warrior', '法师': 'Mage', '刺客': 'Assassin',
  '游侠': 'Ranger', '牧师': 'Priest', '术士': 'Warlock',
  // 通用
  '确定': 'OK',
  '取消': 'Cancel',
  '关闭': 'Close',
  '保存': 'Save',
  '成功': 'Success',
  '失败': 'Failed',
  '加载中……': 'Loading…',
}

/** 翻译：en 模式下查表，缺失回落中文原文；支持 {name} 占位符 */
export function t(zh: string, params?: Record<string, string | number>): string {
  let s = current === 'en' ? (EN[zh] ?? zh) : zh
  if (params) for (const [k, v] of Object.entries(params)) s = s.replace(`{${k}}`, String(v))
  return s
}

/** React 组件内使用：随语言切换自动重渲染 */
export function useT() {
  useLang()
  return t
}
