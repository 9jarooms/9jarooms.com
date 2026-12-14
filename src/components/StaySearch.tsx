'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { MapPin, Search } from 'lucide-react';
import SearchDatePicker from '@/components/SearchDatePicker';

// Search by area and dates (14 Dec 2026). Opens /rooms with only the rooms free for those dates.
// Used on the home page and at the top of /rooms. Not a <form>: the date picker's buttons would submit it.
export default function StaySearch({ areas, area: area0 = '', checkIn: in0 = '', checkOut: out0 = '' }: {
    areas: string[]; area?: string; checkIn?: string; checkOut?: string;
}) {
    const router = useRouter();
    const [area, setArea] = useState(area0);
    const [checkIn, setCheckIn] = useState(in0);
    const [checkOut, setCheckOut] = useState(out0);
    const [hint, setHint] = useState('');

    const go = () => {
        if (checkIn && !checkOut) { setHint('Pick your check-out date too.'); return; }
        const q = new URLSearchParams();
        if (area) q.set('area', area);
        if (checkIn && checkOut) { q.set('in', checkIn); q.set('out', checkOut); }
        router.push(`/rooms${q.size ? `?${q}` : ''}`);
    };

    return (
        <div className="w-full">
            <div className="relative z-50 flex flex-col gap-2 rounded-2xl border border-gray-200 bg-white p-2 shadow-lg sm:flex-row sm:items-center sm:rounded-full sm:pl-5">
                <label className="flex flex-1 items-center gap-2.5 px-2 py-1.5 sm:px-0">
                    <MapPin size={19} className="shrink-0 text-gray-400" />
                    <span className="sr-only">Area</span>
                    <select value={area} onChange={e => setArea(e.target.value)}
                        className="w-full cursor-pointer appearance-none bg-transparent text-[15px] text-gray-900 focus:outline-none">
                        <option value="">Any area in Abuja</option>
                        {areas.map(a => <option key={a} value={a}>{a}</option>)}
                    </select>
                </label>
                <div className="hidden h-7 w-px bg-gray-200 sm:block" />
                <div className="flex items-center justify-between gap-2 px-1 sm:justify-start">
                    <SearchDatePicker checkIn={checkIn} checkOut={checkOut}
                        onChange={(a, b) => { setCheckIn(a); setCheckOut(b); setHint(''); }} />
                    <button type="button" onClick={go}
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-green-500 px-6 py-3 text-sm font-semibold text-white shadow-sm transition-all hover:bg-green-600 active:scale-[0.98] sm:rounded-full">
                        <Search size={16} strokeWidth={2.5} /> Search
                    </button>
                </div>
            </div>
            {hint && <p className="mt-2 inline-block rounded-full bg-amber-50 px-3 py-1 text-[13px] font-medium text-amber-800">{hint}</p>}
        </div>
    );
}
