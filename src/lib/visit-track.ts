// The bridge between a page's own code and the visit tracker (app/stay/VisitTracker.tsx): a component
// says what happened in plain words, the tracker adds it to the visit. Does nothing on a page that has
// no tracker. Never pass anything a guest typed.

type Extra = { s?: string; r?: string };
type Listener = (kind: string, label?: string, extra?: Extra) => void;
let listener: Listener | null = null;

export function visitEvent(kind: string, label?: string, extra?: Extra) {
    try { listener?.(kind, label, extra); } catch { /* tracking never breaks the page */ }
}
export function onVisitEvent(fn: Listener) {
    listener = fn;
    return () => { if (listener === fn) listener = null; };
}
