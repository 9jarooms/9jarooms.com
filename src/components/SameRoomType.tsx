import { Check, Layers } from 'lucide-react';

// A guest pays for a ROOM TYPE, not one exact room (owner, 22 Dec 2026: "you could have 10 studios in the
// same location, same building. All of them look identical in terms of everything that's inside, probably
// layout and maybe a little bit size difference"). One wording for the home page and the /rooms pages.
export const SAME = ['The furniture and the bed', 'The finish and the colours', 'Everything included', 'The price'];
export const DIFFERS = ['The layout (where the bed or door is)', 'The size, by a little', 'The floor or the view'];

export default function SameRoomType({ title, note, children, className = '' }: { title: string; note: string; children?: React.ReactNode; className?: string }) {
    return (
        <div className={`rounded-2xl border-2 border-green-600 bg-white p-5 shadow-sm ${className}`}>
            <div className="flex items-center gap-3">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-green-600 text-white"><Layers size={22} strokeWidth={2.3} /></span>
                <div>
                    <p className="text-[12px] font-bold uppercase tracking-[0.14em] text-green-700">One room type</p>
                    <p className="text-[20px] font-bold leading-tight text-gray-900 sm:text-[22px]">{title}</p>
                </div>
            </div>
            {children}
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl bg-green-50 p-4">
                    <p className="text-[14.5px] font-bold text-green-900">Always the same</p>
                    <ul className="mt-2 space-y-1.5 text-[14.5px] text-gray-800">
                        {SAME.map(x => <li key={x} className="flex items-center gap-2"><Check size={16} strokeWidth={3} className="shrink-0 text-green-600" /> {x}</li>)}
                    </ul>
                </div>
                <div className="rounded-xl bg-amber-50 p-4">
                    <p className="text-[14.5px] font-bold text-amber-900">May differ slightly</p>
                    <ul className="mt-2 space-y-1.5 text-[14.5px] text-gray-800">
                        {DIFFERS.map(x => <li key={x} className="flex items-center gap-2"><span className="grid h-4 w-4 shrink-0 place-items-center text-[15px] font-bold leading-none text-amber-600">≈</span> {x}</li>)}
                    </ul>
                </div>
            </div>
            <p className="mt-4 text-[14.5px] leading-relaxed text-gray-700">{note}</p>
        </div>
    );
}
