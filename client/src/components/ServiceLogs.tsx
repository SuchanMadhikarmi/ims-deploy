import { RefreshCw } from 'lucide-react'
import { useApi } from '../api.ts'
import { Button, Modal, Mono, Notice } from './ui.tsx'

export function ServiceLogs({ name, onClose }: { name: string | null; onClose: () => void }) {
  const { data, error, loading, reload } = useApi<{ lines: string[] }>(name && `/services/${name}/logs`)
  return (
    <Modal side open={!!name} onClose={onClose} title={<Mono className="text-sm">{name}</Mono>} description="Last 200 journal lines">
      <div className="flex h-full flex-col gap-3">
        <div><Button small onClick={reload} disabled={loading}><RefreshCw size={15} strokeWidth={1.5} />Refresh</Button></div>
        {error && <Notice tone="bad">{error}</Notice>}
        <JournalLines lines={data?.lines} className="flex-1" />
      </div>
    </Modal>
  )
}

export const JournalLines = ({ lines, className = '' }: { lines?: string[]; className?: string }) => (
  <pre tabIndex={0} className={`overflow-auto rounded-lg border bg-well p-4 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-soft ${className}`}>
    {lines ? lines.join('\n') || 'No journal lines.' : 'Loading'}
  </pre>
)
