'use client';

import { MessageCircle } from 'lucide-react';

// A WhatsApp button on the pay-online page (the home page). A tap opens the pop-up in LpBooking (WaSheet)
// first (owner, 22 Dec 2026: "handle objections and also make it clear that we receive a lot of messages
// per day, so the response time is slower... and show our guarantee"), and the guest goes on to WhatsApp
// from there. It stays a real link, so it still works if the page's code has not loaded yet. data-wa="ask"
// tells the visit tracker that this tap opened the pop-up, not WhatsApp.
export type WaAsk = { kind: 'question' | 'today' | 'room'; slug?: string };
const EVENT = '9jr:wa';

export function onOpenWa(fn: (ask: WaAsk) => void) {
    const h = (e: Event) => fn((e as CustomEvent<WaAsk>).detail);
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
}

export default function WaButton({ href, ask = { kind: 'question' }, className, style, icon = 16, children }: { href: string; ask?: WaAsk; className?: string; style?: React.CSSProperties; icon?: number; children: React.ReactNode }) {
    return (
        <a href={href} target="_blank" rel="noopener noreferrer" data-wa="ask" className={className} style={style}
            onClick={e => { e.preventDefault(); window.dispatchEvent(new CustomEvent<WaAsk>(EVENT, { detail: ask })); }}>
            {icon > 0 && <MessageCircle size={icon} className="shrink-0" aria-hidden />}{children}
        </a>
    );
}
