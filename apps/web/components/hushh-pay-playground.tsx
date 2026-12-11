'use client';

import { Button, Label, Textarea } from '@veilcommerce/ui';
import { useCallback, useId, useState } from 'react';

import { PayWithHushh } from '@/components/PayWithHushh';
import { HUSHH_SAMPLE_INSTRUCTIONS_JSON } from '@/lib/hushh-sample-instructions';

/**
 * Developer playground: paste the `payInstructions` JSON an invoice returned (the payments-hushh localnet
 * e2e prints one), mount the island, watch it in a real browser. No API call, no persistence; the only
 * network traffic is what the island itself does once a wallet is connected.
 */
export interface HushhPayPlaygroundProps {
  zkAssetsBase: string;
}

export function HushhPayPlayground({ zkAssetsBase }: HushhPayPlaygroundProps) {
  const textareaId = useId();
  const [draft, setDraft] = useState('');
  const [mounted, setMounted] = useState<string | undefined>(undefined);
  const [events, setEvents] = useState<string[]>([]);

  const log = useCallback((line: string) => {
    setEvents((prev) => [...prev.slice(-19), `${new Date().toISOString()} ${line}`]);
  }, []);
  const onPaid = useCallback((r: { txId: string }) => log(`paid txId=${r.txId}`), [log]);
  const onError = useCallback((m: string) => log(`error ${m}`), [log]);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Label htmlFor={textareaId}>Pay instructions JSON (`Invoice.payInstructions`)</Label>
        <Textarea
          id={textareaId}
          data-testid="hushh-instructions-json"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={14}
          spellCheck={false}
          placeholder={HUSHH_SAMPLE_INSTRUCTIONS_JSON}
          className="font-mono text-xs"
        />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            data-testid="hushh-load-sample"
            onClick={() => setDraft(HUSHH_SAMPLE_INSTRUCTIONS_JSON)}
          >
            Load sample
          </Button>
          <Button
            type="button"
            data-testid="hushh-mount"
            disabled={draft.trim() === ''}
            onClick={() => {
              setEvents([]);
              setMounted(undefined);
              // Defer one tick so an identical JSON still remounts a fresh island.
              setTimeout(() => setMounted(draft), 0);
            }}
          >
            Mount island
          </Button>
          {mounted !== undefined ? (
            <Button
              type="button"
              variant="ghost"
              data-testid="hushh-unmount"
              onClick={() => setMounted(undefined)}
            >
              Unmount
            </Button>
          ) : null}
        </div>
      </div>

      {mounted !== undefined ? (
        <PayWithHushh
          key={mounted}
          instructions={mounted}
          zkAssetsBase={zkAssetsBase}
          onPaid={onPaid}
          onError={onError}
        />
      ) : null}

      {events.length > 0 ? (
        <pre
          data-testid="hushh-events"
          className="max-h-48 overflow-auto rounded-md border border-border bg-muted p-3 font-mono text-xs"
        >
          {events.join('\n')}
        </pre>
      ) : null}
    </div>
  );
}
