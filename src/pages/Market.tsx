// 生还者墟市 —— 玩家交易所（占位页，功能待开放）
import { useT } from '@/lib/i18n'
import PixIcon from '@/components/PixIcon'

export default function Market() {
  const t = useT()

  return (
    <div className="space-y-4">
      <h2 className="pixel-font text-lg flex items-center gap-2" style={{ color: 'var(--accent)' }}>
        <PixIcon name="bag" size={22} />
        {t('生还者墟市')}
      </h2>

      <div className="game-card flex flex-col items-center justify-center py-16 text-center gap-4">
        <PixIcon name="bag" size={56} />
        <div className="pixel-font" style={{ color: 'var(--text-secondary)' }}>{t('生还者墟市即将开放')}</div>
        <div className="text-xs leading-6 max-w-sm" style={{ color: 'var(--text-muted)' }}>
          {t('幸存者们在此交换装备与物资。交易行、寄售与竞拍功能正在筹备中，敬请期待。')}
        </div>
      </div>
    </div>
  )
}
