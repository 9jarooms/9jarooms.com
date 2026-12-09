'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, Globe, EyeOff } from 'lucide-react';
import MediaUploader from '@/components/MediaUploader';
import { Sheet, BigButton, Field, Chips, inputCls, naira } from './shared';

// NEW GROUP (9 Dec 2026): one form to set up a room group the way the website sells it.
// Building -> group name -> price -> photos -> the real room numbers inside it.
// Uses ONLY the existing routes (backend unchanged):
//   room numbers that already exist in the building  -> POST /api/crm/room-types/group (moved into the new group)
//   room numbers that don't exist yet                -> POST /api/crm/rooms (added to the building)
//   photos, description, website switch              -> PATCH /api/crm/room-types
// The same group name at the same price in buildings of the same area shows as ONE card on the website.

interface Unit { id: string; code: string; typeId: string | null; price: number | null }
interface Group { id: string; name: string; price: number }
interface Prop { id: string; name: string; area: string | null; live: boolean; units: Unit[]; groups: Group[] }

const NAMES = ['Studio', 'Single room', 'Small studio', 'Room with balcony'];
const norm = (c: string) => c.toUpperCase().replace(/\s+/g, ' ').trim();
// "ST 1A, ST 1B" or one per line. Only commas / new lines split, so a code with a space ("ST 1A") stays whole.
const parseCodes = (t: string) => [...new Set(t.split(/[,\n;]+/).map(norm).filter(Boolean))];

export default function NewGroupSheet({ props, initialPropId, onClose, onDone }: {
    props: Prop[]; initialPropId?: string | null; onClose: () => void; onDone: () => void;
}) {
    const [pid, setPid] = useState(initialPropId && props.some(p => p.id === initialPropId) ? initialPropId : '');
    const [name, setName] = useState('');
    const [price, setPrice] = useState('');
    const [description, setDescription] = useState('');
    const [codesText, setCodesText] = useState('');
    const [images, setImages] = useState<string[]>([]);
    const [visible, setVisible] = useState(true);
    const [okReprice, setOkReprice] = useState(false);
    // room numbers that already exist in ANOTHER building: the same rooms (move them) or different ones?
    const [elsewhereChoice, setElsewhereChoice] = useState<'move' | 'new' | null>(null);
    const [busy, setBusy] = useState(false);
    const [step, setStep] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [folder] = useState(() => `room-types/new-${Math.random().toString(36).slice(2, 10)}`);

    const prop = props.find(p => p.id === pid) || null;
    const p = Number(price);
    const codes = useMemo(() => parseCodes(codesText), [codesText]);
    const plan = useMemo(() => {
        type Away = { code: string; unit: Unit; from: Prop };
        if (!prop) return { existing: [] as Unit[], fresh: [] as string[], repriced: [] as Unit[], away: [] as Away[], unclear: [] as string[] };
        const byCode = new Map(prop.units.map(u => [norm(u.code), u] as const));
        const existing = codes.map(c => byCode.get(c)).filter((u): u is Unit => !!u);
        const notHere = codes.filter(c => !byCode.has(c));
        // the same number in another building is probably the same door listed in the wrong place
        const away: Away[] = [], unclear: string[] = [], fresh: string[] = [];
        for (const c of notHere) {
            const hits = props.filter(x => x.id !== prop.id).flatMap(x => x.units.filter(u => norm(u.code) === c).map(u => ({ code: c, unit: u, from: x })));
            if (hits.length === 1) away.push(hits[0]); else if (hits.length > 1) unclear.push(c); else fresh.push(c);
        }
        const priceIn = (x: Prop, u: Unit) => u.price ?? x.groups.find(g => g.id === u.typeId)?.price ?? null;
        const repriced = p > 0 ? [
            ...existing.filter(u => priceIn(prop, u) != null && priceIn(prop, u) !== p),
            ...(elsewhereChoice === 'move' ? away.filter(a => priceIn(a.from, a.unit) != null && priceIn(a.from, a.unit) !== p).map(a => ({ ...a.unit, price: priceIn(a.from, a.unit) })) : []),
        ] : [];
        // "different rooms": every number found elsewhere (once or in several buildings) is added as new here
        return { existing, fresh: elsewhereChoice === 'new' ? [...fresh, ...away.map(a => a.code), ...unclear] : fresh, repriced, away, unclear };
    }, [prop, props, codes, p, elsewhereChoice]);
    const groupOf = (u: Unit) => prop?.groups.find(g => g.id === u.typeId)?.name;
    const sameNameElsewhere = name.trim()
        ? props.filter(x => x.id !== pid && x.groups.some(g => g.name.trim().toLowerCase() === name.trim().toLowerCase()))
        : [];

    const post = async (url: string, method: string, body: object) => {
        const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || 'Something went wrong');
        return json;
    };

    const save = async () => {
        setError(null);
        if (!prop) return setError('Pick the building first');
        if (name.trim().length < 2) return setError('Give the group a name, e.g. Studio');
        if (!(p > 0)) return setError('Enter the price per night');
        if (codes.length === 0) return setError('Type the room numbers in this group');
        if (codes.length > 50) return setError('At most 50 rooms at a time');
        if (plan.unclear.length && elsewhereChoice !== 'new') return setError(`${plan.unclear.join(', ')} exists in more than one other building. Move it from the Rooms screen (select it, Group, Move to another building), then take it out of this list.`);
        if ((plan.away.length || plan.unclear.length) && !elsewhereChoice) return setError('Some room numbers already exist in another building. Say whether they are the same rooms (move them) or different rooms.');
        if (plan.repriced.length && !okReprice) return setError('Some rooms are at a different price now. Tick the box to confirm the change, or take them out of the list.');
        setBusy(true);
        try {
            let typeId: string | null = null;
            if (plan.existing.length) {
                setStep('Grouping the rooms that are already here…');
                const r = await post('/api/crm/room-types/group', 'POST', { propertyId: prop.id, unitIds: plan.existing.map(u => u.id), name: name.trim(), pricePerNight: p });
                typeId = r.roomTypeId;
            }
            // the same rooms from other buildings: moved, with their calendar and guests (one call per building)
            const moves = elsewhereChoice === 'move'
                ? [...new Set(plan.away.map(a => a.from.id))].map(fid => ({ from: plan.away.find(a => a.from.id === fid)!.from, ids: plan.away.filter(a => a.from.id === fid).map(a => a.unit.id) }))
                : [];
            const moveBatch = async (m: { from: Prop; ids: string[] }) => {
                setStep(`Moving ${m.ids.length} room${m.ids.length === 1 ? '' : 's'} from ${m.from.name}…`);
                return post('/api/crm/rooms/move', 'POST', typeId
                    ? { unitIds: m.ids, toPropertyId: prop.id, roomTypeId: typeId, confirmPrice: okReprice }
                    : { unitIds: m.ids, toPropertyId: prop.id, name: name.trim(), pricePerNight: p, confirmPrice: okReprice });
            };
            let pending = moves;
            if (!typeId && pending.length) {
                typeId = (await moveBatch(pending[0])).roomTypeId;
                pending = pending.slice(1);
            }
            let rest = plan.fresh;
            if (!typeId && rest.length) {
                // no room here yet: add the first one (it gets its own group), then find that group
                setStep(`Adding ${rest[0]}…`);
                await post('/api/crm/rooms', 'POST', { propertyId: prop.id, codes: [rest[0]], pricePerNight: p });
                const all = await fetch('/api/crm/rooms', { cache: 'no-store' }).then(r => r.json());
                const fresh = (all.properties || []).find((x: Prop) => x.id === prop.id)?.units.find((u: Unit) => norm(u.code) === rest[0]);
                if (!fresh?.typeId) throw new Error(`${rest[0]} was added, but its group could not be found. Refresh and finish it from "Photos & price".`);
                typeId = fresh.typeId;
                rest = rest.slice(1);
            }
            // keep it off the website until every step is done (the routes create groups switched on)
            await post('/api/crm/room-types', 'PATCH', { roomTypeId: typeId, isActive: false });
            for (const m of pending) await moveBatch(m);
            if (rest.length) {
                setStep(`Adding ${rest.length} new room${rest.length === 1 ? '' : 's'}…`);
                await post('/api/crm/rooms', 'POST', { propertyId: prop.id, codes: rest, roomTypeId: typeId });
            }
            setStep('Saving the name, photos and description…');
            await post('/api/crm/room-types', 'PATCH', {
                roomTypeId: typeId, name: name.trim(), pricePerNight: p, isActive: visible, images,
                description: description.trim() || null,
            });
            onDone();
        } catch (e: unknown) {
            setError(`${(e as Error)?.message || 'Could not create the group'}. Anything already saved is hidden from the website: finish it with "Photos & price".`);
        } finally {
            setBusy(false); setStep(null);
        }
    };

    return (
        <Sheet title="New group" subtitle="Rooms that are the same: same furniture, same finish, same price" onClose={onClose}>
            {error && <p className="text-[13px] text-red-600 bg-red-50 rounded-xl px-3 py-2">{error}</p>}

            <Field label="1 · Building" hint={prop ? `${prop.area || 'No area set'} · ${prop.live ? 'on the website' : 'not on the website yet'}` : 'Each building has its own address, so each gets its own group.'}>
                <select className={inputCls} value={pid} onChange={e => { setPid(e.target.value); setOkReprice(false); }}>
                    <option value="">Choose the building…</option>
                    {props.map(x => <option key={x.id} value={x.id}>{x.name}{x.area ? ` · ${x.area}` : ''}</option>)}
                </select>
            </Field>

            <Field label="2 · Group name (guests see this)" hint="Use the same name in every building, e.g. Studio. The website then shows one card: “Studio in Garki”.">
                <input className={inputCls} value={name} onChange={e => setName(e.target.value)} placeholder="Studio" maxLength={80} />
                <div className="mt-2"><Chips options={NAMES.map(n => ({ value: n, label: n }))} value={name} onChange={setName} /></div>
                {sameNameElsewhere.length > 0 && (
                    <p className="mt-2 text-[12.5px] text-green-800 bg-green-50 rounded-lg px-2.5 py-1.5">
                        Also called “{name.trim()}” in: {sameNameElsewhere.map(x => x.name).join(', ')}. Same price in the same area = one card on the website.
                    </p>
                )}
            </Field>

            <Field label="3 · Price per night (₦)" hint="Every room in the group sells at this price. Only rooms at the same price go in one group.">
                <input type="number" inputMode="numeric" min={0} className={inputCls} value={price} onChange={e => { setPrice(e.target.value); setOkReprice(false); }} placeholder="35000" />
            </Field>

            <Field label="4 · Room numbers in this group" hint="Separate with commas or one per line, e.g. ST 1A, ST 1B, ST 1C">
                <textarea className={`${inputCls} min-h-[92px]`} value={codesText} onChange={e => setCodesText(e.target.value)} placeholder={'ST 1A, ST 1B, ST 1C, ST 1D'} />
                {prop && codes.length > 0 && (
                    <div className="mt-2 rounded-xl border border-gray-200 bg-gray-50 p-3 text-[13px] space-y-1.5">
                        <p className="font-semibold text-gray-900">{codes.length} room{codes.length === 1 ? '' : 's'} in this group</p>
                        {plan.existing.length > 0 && (
                            <p className="text-gray-700"><b>Already in {prop.name}</b> (will move into this group): {plan.existing.map(u => `${u.code}${groupOf(u) ? ` (now in ${groupOf(u)})` : ''}`).join(', ')}</p>
                        )}
                        {plan.fresh.length > 0 && <p className="text-gray-700"><b>New rooms</b> (will be added to {prop.name}): {plan.fresh.join(', ')}</p>}
                    </div>
                )}
                {prop && (plan.away.length > 0 || plan.unclear.length > 0) && (
                    <div className="mt-2 rounded-xl border-2 border-amber-300 bg-amber-50 p-3 text-[13px] text-amber-900 space-y-2">
                        <p><AlertTriangle size={14} className="inline -mt-0.5 mr-1" /><b>Already in another building:</b> {[...plan.away.map(a => `${a.code} (${a.from.name})`), ...plan.unclear.map(c => `${c} (several buildings)`)].join(', ')}. Are these the same rooms?</p>
                        <div className="flex flex-col gap-1.5">
                            <label className="flex items-start gap-2"><input type="radio" name="away" className="mt-0.5" checked={elsewhereChoice === 'move'} onChange={() => { setElsewhereChoice('move'); setOkReprice(false); }} />
                                <span><b>Same rooms: move them to {prop.name}.</b> Their calendar and guests come too, and upcoming guests get this building&apos;s address.</span></label>
                            <label className="flex items-start gap-2"><input type="radio" name="away" className="mt-0.5" checked={elsewhereChoice === 'new'} onChange={() => { setElsewhereChoice('new'); setOkReprice(false); }} />
                                <span><b>Different rooms</b> that happen to have the same number: add them as new rooms.</span></label>
                        </div>
                    </div>
                )}
                {plan.unclear.length > 0 && elsewhereChoice === 'move' && (
                    <p className="mt-2 text-[13px] text-red-700 bg-red-50 rounded-xl px-3 py-2">{plan.unclear.join(', ')} exists in more than one other building. Take it out of this list and move it from the Rooms screen.</p>
                )}
                {plan.repriced.length > 0 && (
                    <label className="mt-2 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-[13px] text-amber-900">
                        <input type="checkbox" className="mt-0.5 h-4 w-4" checked={okReprice} onChange={e => setOkReprice(e.target.checked)} />
                        <span><AlertTriangle size={14} className="inline -mt-0.5 mr-1" /><b>Price change:</b> {plan.repriced.map(u => `${u.code} is ${naira(u.price ?? prop?.groups.find(g => g.id === u.typeId)?.price ?? 0)}`).join(', ')} now. In this group they will be {naira(p)}. Tick to confirm, or remove them from the list.</span>
                    </label>
                )}
            </Field>

            <Field label="5 · Photos" hint="Photos of rooms in this group. First photo is the cover. Mix a few different rooms so guests see they match.">
                <MediaUploader existingUrls={images} onUpload={setImages} folder={folder} />
            </Field>

            <Field label="Short description (optional)" hint="One or two sentences, e.g. A private studio with its own kitchenette and bathroom.">
                <textarea className={`${inputCls} min-h-[72px]`} maxLength={500} value={description} onChange={e => setDescription(e.target.value)} />
            </Field>

            <button type="button" onClick={() => setVisible(v => !v)}
                className={`w-full rounded-2xl border px-4 py-3.5 flex items-center gap-3 text-left ${visible ? 'border-green-200 bg-green-50' : 'border-gray-200 bg-gray-50'}`}>
                {visible ? <Globe size={20} className="text-green-600 shrink-0" /> : <EyeOff size={20} className="text-gray-400 shrink-0" />}
                <span className="flex-1">
                    <span className="block font-semibold text-[15px] text-gray-900">{visible ? 'Show on the website' : 'Hidden from the website'}</span>
                    <span className="block text-[12.5px] text-gray-500">{visible ? (prop?.live ? 'Guests can book it online.' : 'It shows once the building is switched on.') : 'Only staff can book it, from this app.'}</span>
                </span>
                <span className={`w-12 h-7 rounded-full p-1 ${visible ? 'bg-green-500' : 'bg-gray-300'}`}><span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${visible ? 'translate-x-5' : ''}`} /></span>
            </button>

            {step && <p className="text-[13px] text-gray-600">{step}</p>}
            <BigButton onClick={save} busy={busy}>Create group</BigButton>
        </Sheet>
    );
}
