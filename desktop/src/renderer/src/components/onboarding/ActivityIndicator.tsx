import { useEffect, useState } from 'react'
import { Square } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { windowBridge } from '@/web/window-bridge'

export function ActivityIndicator(): React.JSX.Element | null {
  const t = useTranslate()
  const [recording, setRecording] = useState(false)
  const guide = windowBridge()?.guide
  useEffect(() => guide?.onActivity((status) => setRecording(status.recording)), [guide])
  if (!recording || !guide) {
    return null
  }
  return createPortal(
    <Button
      className="fixed left-1/2 top-3 z-[150] -translate-x-1/2 shadow-floating"
      size="sm"
      variant="destructive"
      onClick={() => void guide.activity('stop')}
    >
      <Square fill="currentColor" />
      {t('windowGuide.stop', 'Recording screen · Stop')}
    </Button>,
    document.body
  )
}
