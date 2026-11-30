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
