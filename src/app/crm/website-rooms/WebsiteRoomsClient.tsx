'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Check } from 'lucide-react';
import WebsiteLinkMaker, { type LinkType } from '@/components/WebsiteLinkMaker';

// Website rooms (pilot, 14 Dec 2026): the rooms sold ONLY on the website. The sales team sends guests a
// booking link for them (top card); an admin picks which rooms they are (bottom card).

type Unit = { id: string; code: string; typeId: string; typeName: string; price: number; website: boolean; freeTonight: boolean };
type Building = { id: string; name: string; area: string; live: boolean; hasAddress: boolean; units: Unit[] };
type Data = { buildings: Building[]; configured: boolean; online: boolean; canEdit: boolean };

const card = 'bg-white rounded-2xl border border-stone-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.05)] mb-5';
const head = 'px-5 py-3.5 text-sm font-bold text-stone-700 border-b border-stone-200';

export default function WebsiteRoomsClient() {
    const [data, setData] = useState<Data | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [saving, setSaving] = useState(false);
    const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
    const [copied, setCopied] = useState(false);

    const load = useCallback(async () => {
        const res = await fetch('/api/crm/website-rooms', { cache: 'no-store' });
        const j = await res.json().catch(() => null);
        if (!res.ok || !j) { setError(j?.error || 'Could not load the rooms'); return; }
        setData(j);
        setPicked(new Set((j.buildings as Building[]).flatMap(b => b.units.filter(u => u.website).map(u => u.id))));
    }, []);
    useEffect(() => { load(); }, [load]);

    const saved = useMemo(() => new Set((data?.buildings || []).flatMap(b => b.units.filter(u => u.website).map(u => u.id))), [data]);
    const changed = picked.size !== saved.size || [...picked].some(id => !saved.has(id));

    // the link maker offers each room type that has website rooms, in the building that has them
    const linkTypes: LinkType[] = useMemo(() => {
        const out: LinkType[] = [];
        for (const b of data?.buildings || []) {
            const seen = new Map<string, Unit[]>();
            for (const u of b.units.filter(x => x.website)) seen.set(u.typeId, [...(seen.get(u.typeId) || []), u]);
            for (const [typeId, us] of seen) {
                out.push({ propertyId: b.id, roomTypeId: typeId, price: us[0].price,
                    label: `${us[0].typeName} · ${b.name} · ₦${us[0].price.toLocaleString()} (${us.map(u => u.code).join(', ')})` });
            }
        }
        return out;
    }, [data]);

    // the message for the sales team's group chat: what is website-only now
    const message = useMemo(() => {
        if (!data) return '';
        const lines = data.buildings
            .map(b => ({ b, codes: b.units.filter(u => saved.has(u.id)).map(u => u.code) }))
            .filter(x => x.codes.length)
            .map(x => `${x.b.name}: ${x.codes.join(', ')}`);
        if (!lines.length) return '';
        return [
            'WEBSITE-ONLY ROOMS',
            'From today we do NOT book these rooms on WhatsApp. If a guest wants one, send them a booking link (Console → Website rooms → "Make a booking link"). They pay on the website and the booking shows in the app by itself.',
            '',
            ...lines,
            '',
            'Every other room: book in the app as usual, and record each booking straight away.',
        ].join('\n');
    }, [data, saved]);

    const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

    const save = async () => {
        if (!confirm(`Save ${picked.size} website rooms?\n\nThese rooms will be sold only on the website. Listings with no website rooms come off the website (all rooms stay in the staff app).`)) return;
        setSaving(true); setNote(null);
        const res = await fetch('/api/crm/website-rooms', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roomIds: [...picked] }) });
        const j = await res.json().catch(() => ({}));
        setSaving(false);
        if (!res.ok) { setNote({ ok: false, text: j.error || 'Could not save' }); return; }
        setNote({ ok: true, text: `Saved: ${j.count} website rooms.` + (j.needAddress?.length ? ` Not on the website yet, because the address is missing: ${j.needAddress.join(', ')}. Add the address (Properties → Edit), then press Save here again.` : '') });
        await load();
    };

    const copyMessage = async () => {
        try { await navigator.clipboard.writeText(message); setCopied(true); } catch { window.prompt('Copy this message', message); }
    };

    if (error) return <div className="p-6 text-red-700">{error}</div>;
    if (!data) return <div className="p-6 text-stone-500">Loading…</div>;

    return (
        <div className="p-4 sm:p-6 max-w-3xl">
            <h1 className="text-[22px] sm:text-[26px] font-extrabold tracking-tight text-stone-900 mb-1">Website rooms</h1>
            <p className="text-[14px] text-stone-500 mb-4">
                These rooms are booked only on the website. Do not book them on WhatsApp: send the guest a booking link instead.
            </p>

            <div className={card}>
                <h2 className={head}>Make a booking link</h2>
                <div className="px-5 py-4">
                    {linkTypes.length
                        ? <WebsiteLinkMaker types={linkTypes} online={data.online} />
                        : <p className="text-[14px] text-stone-500">No website rooms yet.</p>}
                </div>
            </div>

            {message && (
                <div className={card}>
                    <h2 className={head}>Message for the sales group</h2>
                    <div className="px-5 py-4 space-y-3">
                        <pre className="whitespace-pre-wrap rounded-lg bg-stone-50 border border-stone-200 p-3 text-[13px] text-stone-700 font-sans">{message}</pre>
                        <button type="button" onClick={copyMessage} className="h-10 px-4 rounded-lg border border-stone-300 text-[14px] font-semibold flex items-center gap-1.5">
                            {copied ? <><Check className="h-4 w-4" />Copied</> : <><Copy className="h-4 w-4" />Copy message</>}
                        </button>
                    </div>
                </div>
            )}

            <div className={card}>
                <h2 className={head}>
                    Rooms {data.canEdit ? '(tick the website rooms)' : ''} · {saved.size} on the website now
                </h2>
                <div className="px-5 py-4 space-y-5">
                    {!data.configured && (
                        <p className="rounded-lg bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
                            No website rooms chosen yet: until you save a list, the website shows every room of the listings that are on it.
                        </p>
                    )}
                    {note && <p className={`text-[13px] rounded-lg px-3 py-2 ${note.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>{note.text}</p>}
                    {data.buildings.map(b => {
                        const types = [...new Map(b.units.map(u => [u.typeId, u])).values()];
                        return (
                            <div key={b.id}>
                                <div className="flex flex-wrap items-baseline gap-x-2 mb-2">
                                    <h3 className="text-[15px] font-bold text-stone-900">{b.name}</h3>
                                    <span className="text-[12.5px] text-stone-500">{b.area}</span>
                                    {b.live && <span className="text-[11.5px] font-semibold text-green-700 bg-green-50 rounded px-1.5">on website</span>}
                                    {!b.hasAddress && <span className="text-[11.5px] font-semibold text-red-700 bg-red-50 rounded px-1.5">no address</span>}
                                </div>
                                {types.map(t => (
                                    <div key={t.typeId} className="mb-2">
                                        <p className="text-[12.5px] text-stone-500 mb-1">{t.typeName} · ₦{t.price.toLocaleString()}</p>
                                        <div className="flex flex-wrap gap-1.5">
                                            {b.units.filter(u => u.typeId === t.typeId).map(u => {
                                                const on = picked.has(u.id);
                                                return (
                                                    <button key={u.id} type="button" disabled={!data.canEdit} onClick={() => toggle(u.id)}
                                                        aria-pressed={on} title={u.freeTonight ? 'Free tonight' : 'Taken tonight'}
                                                        className={`h-9 min-w-[3.25rem] px-2.5 rounded-lg border text-[13px] font-semibold flex items-center gap-1.5 transition-colors ${on ? 'bg-green-600 border-green-600 text-white' : 'bg-white border-stone-300 text-stone-700'} disabled:cursor-default`}>
                                                        <span className={`h-1.5 w-1.5 rounded-full ${u.freeTonight ? (on ? 'bg-white' : 'bg-green-500') : 'bg-stone-400'}`} />
                                                        {u.code}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        );
                    })}
                    <p className="text-[12.5px] text-stone-500">Green dot: free tonight. Grey dot: taken tonight.</p>
                    {data.canEdit && (
                        <div className="sticky bottom-3 flex items-center gap-3">
                            <button type="button" disabled={!changed || saving} onClick={save}
                                className="h-11 px-5 rounded-lg bg-stone-900 text-white text-[15px] font-semibold disabled:opacity-40 shadow">
                                {saving ? 'Saving…' : `Save ${picked.size} website rooms`}
                            </button>
                            {changed && <button type="button" onClick={() => setPicked(new Set(saved))} className="text-[14px] text-stone-600 underline">Undo changes</button>}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
