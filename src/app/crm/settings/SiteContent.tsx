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

    useEffect(() => {
        fetch('/api/crm/site-settings').then(r => r.json()).then(({ settings }) => {
            if (settings?.contact_phone) setPhone(String(settings.contact_phone));
            if (settings?.contact_whatsapp) setWhatsapp(String(settings.contact_whatsapp));
            if (settings?.category_thumbnails) setThumbs({ budget: '', standard: '', luxury: '', ...settings.category_thumbnails });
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
    return (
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
    );
}
