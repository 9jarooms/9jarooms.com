'use client';

import { useEffect, useState } from 'react';
import MediaUploader from '@/components/MediaUploader';

const CATS = [{ key: 'budget', label: 'Budget' }, { key: 'standard', label: 'Standard' }, { key: 'luxury', label: 'Luxury' }];
type Thumbs = { budget: string; standard: string; luxury: string };

// Admins: the contact numbers guests see, and the home page category photos.
export default function SiteContent() {
    const [phone, setPhone] = useState('');
    const [whatsapp, setWhatsapp] = useState('');
    const [thumbs, setThumbs] = useState<Thumbs>({ budget: '', standard: '', luxury: '' });
    const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
    const [online, setOnline] = useState(false);
    const [terms, setTerms] = useState('');
    const [termsSaved, setTermsSaved] = useState('');

    useEffect(() => {
        fetch('/api/crm/site-settings').then(r => r.json()).then(({ settings }) => {
            if (settings?.contact_phone) setPhone(String(settings.contact_phone));
            if (settings?.contact_whatsapp) setWhatsapp(String(settings.contact_whatsapp));
            if (settings?.category_thumbnails) setThumbs({ budget: '', standard: '', luxury: '', ...settings.category_thumbnails });
            setOnline(!!settings?.online_booking?.enabled);
            if (typeof settings?.booking_policies === 'string') { setTerms(settings.booking_policies); setTermsSaved(settings.booking_policies); }
        }).catch(() => {});
    }, []);

    const save = async (key: string, value: unknown) => {
        setNote(null);
        const res = await fetch('/api/crm/site-settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, value }) });
        const json = await res.json().catch(() => ({}));
        setNote(res.ok ? { ok: true, text: 'Saved' } : { ok: false, text: json.error || 'Could not save' });
        return res.ok;
    };

    const input = 'border border-stone-300 rounded-md px-2.5 py-2 text-sm flex-1 min-w-0';
    const btn = 'px-3 py-2 rounded-md bg-stone-900 text-white text-sm font-semibold';
    const flipOnline = async () => {
        const next = !online;
        const ask = next
            ? 'Switch ON online booking? Guests will be able to book and pay on the website straight away. Do this only after one real test booking has gone through.'
            : 'Switch OFF online booking? Guests will only be able to enquire on WhatsApp.';
        if (!window.confirm(ask)) return;
        if (await save('online_booking', { enabled: next })) setOnline(next);
    };

    return (
        <>
        <div className="bg-white rounded-2xl border border-stone-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.05)] mb-5">
            <h2 className="px-5 py-3.5 text-sm font-bold text-stone-700 border-b border-stone-200">Online booking and terms</h2>
            <div className="px-5 py-4 space-y-4">
                <div className="flex items-center justify-between gap-4">
                    <div>
                        <p className="text-sm font-semibold text-stone-900">Guests can book and pay on the website</p>
                        <p className="text-[13px] text-stone-500">{online ? 'ON: the room pages show the booking form and Pay button.' : 'OFF: guests can only enquire on WhatsApp. Admins still see the form, to make a test booking.'}</p>
                    </div>
                    <button type="button" role="switch" aria-checked={online} onClick={flipOnline}
                        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${online ? 'bg-green-600' : 'bg-stone-300'}`}>
                        <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${online ? 'left-[22px]' : 'left-0.5'}`} />
                    </button>
                </div>
                <div>
                    <p className="text-sm font-semibold text-stone-900">Booking terms</p>
                    <p className="text-[13px] text-stone-500 mb-2">Shown at 9jarooms.com/terms; every guest agrees to them when they pay. Start a line with &quot;## &quot; for a heading and &quot;- &quot; for a point.</p>
                    <textarea aria-label="Booking terms" rows={12} className="w-full border border-stone-300 rounded-md px-2.5 py-2 text-sm font-mono" value={terms} onChange={e => setTerms(e.target.value)} />
                    <button type="button" disabled={terms === termsSaved} className="mt-2 px-3 py-2 rounded-md bg-stone-900 text-white text-sm font-semibold disabled:opacity-40"
                        onClick={async () => { if (await save('booking_policies', terms)) setTermsSaved(terms); }}>Save terms</button>
                </div>
            </div>
        </div>
        <div className="bg-white rounded-2xl border border-stone-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.05)] mb-5">
            <h2 className="px-5 py-3.5 text-sm font-bold text-stone-700 border-b border-stone-200">Website contact and photos</h2>
            <div className="px-5 py-4 space-y-3">
                {note && <p className={`text-[13px] rounded-lg px-3 py-2 ${note.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>{note.text}</p>}
                <div className="flex gap-2">
                    <input aria-label="Contact phone" placeholder="Contact phone" className={input} value={phone} onChange={e => setPhone(e.target.value)} />
                    <button type="button" className={btn} onClick={() => save('contact_phone', phone)}>Save</button>
                </div>
                <div className="flex gap-2">
                    <input aria-label="WhatsApp number" placeholder="WhatsApp number" className={input} value={whatsapp} onChange={e => setWhatsapp(e.target.value)} />
                    <button type="button" className={btn} onClick={() => save('contact_whatsapp', whatsapp)}>Save</button>
                </div>
                <div className="grid sm:grid-cols-3 gap-4 pt-2">
                    {CATS.map(c => {
                        const current = thumbs[c.key as keyof Thumbs];
                        return (
                            <div key={c.key}>
                                <p className="text-sm font-semibold text-stone-800 mb-2">{c.label} photo</p>
                                <MediaUploader single bucket="property-media" folder="category-thumbs" existingUrls={current ? [current] : []}
                                    onUpload={async urls => {
                                        if (!urls[0]) return;
                                        const next = { ...thumbs, [c.key]: urls[0] };
                                        if (await save('category_thumbnails', next)) setThumbs(next);
                                    }} />
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
        </>
    );
}
