// GM 管理后台：玩家回档 / 字段修正 / 操作日志审计
// 入口仅对 data/admins.json 名单内账号可见，服务端二次校验权限
import { useEffect, useMemo, useState } from 'react'
import { apiClient } from '@/lib/api'
import { getToken } from '@/lib/auth'
import PixIcon from '@/components/PixIcon'

interface PlayerEntry { name: string; version: number; savedAt: number }
interface PlayerSummary {
  name: string; version: number; playerName?: string; classId?: string
  level?: number; exp?: number; gold?: number; diamonds?: number
  maxLayer?: number; inventoryCount: number
}
interface SnapshotEntry { index: number; version: number; savedAt: number }
interface OpEntry { t: number; op: string; ok: boolean; detail?: string; v?: number }

const fmtTime = (t: number) => t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '-'

export default function Admin() {
  const token = getToken()
  const [allowed, setAllowed] = useState<boolean | null>(null)
  const [players, setPlayers] = useState<PlayerEntry[]>([])
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [info, setInfo] = useState<PlayerSummary | null>(null)
  const [snapshots, setSnapshots] = useState<SnapshotEntry[]>([])
  const [oplog, setOplog] = useState<OpEntry[]>([])
  const [dGold, setDGold] = useState('')
  const [dDiamonds, setDDiamonds] = useState('')
  const [dExp, setDExp] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const toast = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 3000) }

  useEffect(() => {
    apiClient.admin.check.query({ token }).then((r) => {
      setAllowed(r.admin)
      if (r.admin) apiClient.admin.players.query({ token }).then(setPlayers).catch(() => {})
    }).catch(() => setAllowed(false))
  }, [token])

  const loadPlayer = async (name: string) => {
    setSelected(name)
    setInfo(null); setSnapshots([]); setOplog([])
    try {
      const [i, s, l] = await Promise.all([
        apiClient.admin.info.query({ token, playerName: name }),
        apiClient.admin.snapshots.query({ token, playerName: name }),
        apiClient.admin.oplog.query({ token, playerName: name, limit: 100 }),
      ])
      setInfo(i); setSnapshots(s); setOplog(l as OpEntry[])
    } catch (e) { toast((e as Error).message) }
  }

  const refreshPlayers = () => apiClient.admin.players.query({ token }).then(setPlayers).catch(() => {})

  const doRollback = async (idx: number, v: number) => {
    if (!selected || busy) return
    if (!window.confirm(`确定将 ${selected} 回档到快照 #${idx}（v${v}）？当前进度将被覆盖！`)) return
    setBusy(true)
    try {
      const r = await apiClient.admin.rollback.mutate({ token, playerName: selected, index: idx })
      toast(r.message)
      await loadPlayer(selected); refreshPlayers()
    } catch (e) { toast((e as Error).message) } finally { setBusy(false) }
  }

  const doAdjust = async () => {
    if (!selected || busy) return
    const gold = parseInt(dGold || '0', 10) || 0
    const diamonds = parseInt(dDiamonds || '0', 10) || 0
    const exp = parseInt(dExp || '0', 10) || 0
    if (!gold && !diamonds && !exp) { toast('请至少填一项修正值（负数为扣除）'); return }
    if (!window.confirm(`确定对 ${selected} 修正：金币 ${gold} / 钻石 ${diamonds} / 经验 ${exp}？`)) return
    setBusy(true)
    try {
      const r = await apiClient.admin.adjust.mutate({ token, playerName: selected, gold, diamonds, exp })
      toast(r.success ? `修正完成：金币 ${r.after?.gold} / 钻石 ${r.after?.diamonds} / 经验 ${r.after?.exp}` : r.message)
      setDGold(''); setDDiamonds(''); setDExp('')
      await loadPlayer(selected); refreshPlayers()
    } catch (e) { toast((e as Error).message) } finally { setBusy(false) }
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return q ? players.filter((p) => p.name.includes(q)) : players
  }, [players, search])

  if (allowed === null) return <div className="p-8 text-center text-sm" style={{ color: 'var(--text-muted)' }}>校验权限中……</div>
  if (!allowed) return <div className="p-8 text-center text-sm" style={{ color: 'var(--danger)' }}>无管理员权限</div>

  return (
    <div className="space-y-4">
      <h2 className="pixel-font text-lg flex items-center gap-2" style={{ color: 'var(--accent)' }}>
        <PixIcon name="gear" size={22} /> GM 管理后台
      </h2>
      {msg && (
        <div className="rounded px-3 py-2 text-xs" style={{ backgroundColor: 'rgba(63,185,80,0.15)', color: '#3FB950' }}>{msg}</div>
      )}

      <div className="flex flex-col gap-4 lg:flex-row">
        {/* 玩家列表 */}
        <div className="game-card w-full p-3 lg:w-[280px]">
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索玩家名…"
            className="mb-2 w-full rounded px-2 py-1.5 text-xs outline-none"
            style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)', border: '1px solid var(--border-color)' }} />
          <div className="max-h-[420px] space-y-1 overflow-y-auto">
            {filtered.map((p) => (
              <button key={p.name} onClick={() => loadPlayer(p.name)}
                className="w-full rounded px-2 py-1.5 text-left text-xs transition-colors"
                style={{
                  backgroundColor: selected === p.name ? 'rgba(163,113,247,0.2)' : 'transparent',
                  color: selected === p.name ? '#A371F7' : 'var(--text-secondary)',
                }}>
                <div className="font-bold">{p.name}</div>
                <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>v{p.version} · {fmtTime(p.savedAt)}</div>
              </button>
            ))}
            {filtered.length === 0 && <div className="p-3 text-center text-xs" style={{ color: 'var(--text-muted)' }}>无匹配玩家</div>}
          </div>
        </div>

        {/* 详情面板 */}
        <div className="flex-1 space-y-4">
          {!selected ? (
            <div className="game-card p-8 text-center text-sm" style={{ color: 'var(--text-muted)' }}>选择左侧玩家查看详情</div>
          ) : (
            <>
              {/* 存档摘要 */}
              {info && (
                <div className="game-card p-3">
                  <div className="mb-2 text-xs font-bold" style={{ color: 'var(--text-secondary)' }}>
                    {selected}（{info.playerName || '未创建角色'}）· 存档 v{info.version}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4" style={{ color: 'var(--text-muted)' }}>
                    <div>等级：<span style={{ color: 'var(--text-primary)' }}>{info.level ?? '-'}</span></div>
                    <div>经验：<span style={{ color: 'var(--text-primary)' }}>{info.exp ?? '-'}</span></div>
                    <div>金币：<span style={{ color: '#C9A84C' }}>{info.gold ?? '-'}</span></div>
                    <div>钻石：<span style={{ color: '#58A6FF' }}>{info.diamonds ?? '-'}</span></div>
                    <div>职业：<span style={{ color: 'var(--text-primary)' }}>{info.classId ?? '-'}</span></div>
                    <div>最高层：<span style={{ color: 'var(--text-primary)' }}>{info.maxLayer ?? '-'}</span></div>
                    <div>背包：<span style={{ color: 'var(--text-primary)' }}>{info.inventoryCount} 件</span></div>
                  </div>
                </div>
              )}

              {/* 回档 + 修正 */}
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="game-card p-3">
                  <div className="mb-2 text-xs font-bold" style={{ color: 'var(--text-secondary)' }}>存档快照（最近 3 版）</div>
                  {snapshots.length === 0 ? (
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>暂无快照</div>
                  ) : snapshots.map((s) => (
                    <div key={s.index} className="mb-1.5 flex items-center justify-between rounded px-2 py-1.5 text-xs"
                      style={{ backgroundColor: 'var(--bg-hover)' }}>
                      <span style={{ color: 'var(--text-secondary)' }}>#{s.index} · v{s.version} · {fmtTime(s.savedAt)}</span>
                      <button onClick={() => doRollback(s.index, s.version)} disabled={busy}
                        className="rounded px-2 py-0.5 text-[10px] font-bold"
                        style={{ backgroundColor: 'rgba(248,81,73,0.15)', color: '#F85149', border: '1px solid #F85149' }}>
                        回档到此版
                      </button>
                    </div>
                  ))}
                </div>

                <div className="game-card p-3">
                  <div className="mb-2 text-xs font-bold" style={{ color: 'var(--text-secondary)' }}>字段修正（负数为扣除）</div>
                  {([['金币', dGold, setDGold], ['钻石', dDiamonds, setDDiamonds], ['经验', dExp, setDExp]] as const).map(([label, val, set]) => (
                    <div key={label} className="mb-1.5 flex items-center gap-2">
                      <span className="w-10 text-xs" style={{ color: 'var(--text-muted)' }}>{label}</span>
                      <input value={val} onChange={(e) => set(e.target.value.replace(/[^0-9-]/g, ''))} placeholder="0"
                        className="flex-1 rounded px-2 py-1 text-xs outline-none"
                        style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)', border: '1px solid var(--border-color)' }} />
                    </div>
                  ))}
                  <button onClick={doAdjust} disabled={busy} className="game-btn-primary mt-2 w-full text-xs">执行修正</button>
                  <div className="mt-1.5 text-[10px]" style={{ color: 'var(--text-muted)' }}>修正会写入该玩家的操作日志（admin_adjust）</div>
                </div>
              </div>

              {/* 操作日志 */}
              <div className="game-card p-3">
                <div className="mb-2 text-xs font-bold" style={{ color: 'var(--text-secondary)' }}>操作日志（最新 100 条）</div>
                <div className="max-h-[300px] space-y-1 overflow-y-auto text-[11px]">
                  {oplog.length === 0 && <div style={{ color: 'var(--text-muted)' }}>暂无日志</div>}
                  {oplog.map((l, i) => (
                    <div key={i} className="flex gap-2">
                      <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>{fmtTime(l.t)}</span>
                      <span className="shrink-0 font-bold" style={{ color: l.ok ? '#3FB950' : '#F85149' }}>{l.op}</span>
                      <span className="truncate" style={{ color: 'var(--text-secondary)' }}>{l.detail || ''}{l.v ? ` (v${l.v})` : ''}</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
