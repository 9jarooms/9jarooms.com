'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import 'leaflet/dist/leaflet.css';
import { LANDMARKS, type LatLng } from '@/lib/areas';

// A map of Abuja with a circle for each area we have rooms in (never the building: the exact
// address is sent once the guest pays), plus the Central Area and Wuse 2 for scale.
// Free OpenStreetMap map; no key needed.

export type MapArea = { key: string; name: string; at: LatLng; radius: number; label: string; href?: string };

export default function AreaMap({ areas, selected, height = 340 }: { areas: MapArea[]; selected?: string | null; height?: number }) {
    const box = useRef<HTMLDivElement>(null);
    const router = useRouter();
    const key = JSON.stringify([areas, selected]);

    useEffect(() => {
        let gone = false;
        let map: import('leaflet').Map | null = null;
        (async () => {
            const L = (await import('leaflet')).default;
            if (gone || !box.current) return;
            map = L.map(box.current, { scrollWheelZoom: false, zoomControl: true, attributionControl: true });
            // OpenStreetMap's own tiles: free with the credit shown, fine for a small site's traffic.
            // If visits grow a lot, move to a keyed service (MapTiler or Stadia free tiers).
            L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 17,
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
            }).addTo(map);

            const points: LatLng[] = [];
            for (const lm of LANDMARKS) {
                if (areas.some(a => a.name === lm.short)) continue;   // an area of ours already marks it
                L.circleMarker(lm.at, { radius: 6, color: '#111827', weight: 2, fillColor: '#fff', fillOpacity: 1 })
                    .bindTooltip(lm.short, { permanent: true, direction: 'top', offset: [0, -6], className: 'nr-map-landmark' })
                    .addTo(map);
                points.push(lm.at);
            }
            for (const a of areas) {
                const on = !selected || selected === a.key;
                const c = L.circle(a.at, {
                    radius: a.radius, color: '#008737', weight: on ? 2.5 : 1.5,
                    fillColor: '#22c55e', fillOpacity: selected === a.key ? 0.35 : on ? 0.22 : 0.1,
                }).bindTooltip(a.label, { permanent: true, direction: 'center', className: 'nr-map-area' }).addTo(map);
                if (a.href) c.on('click', () => router.push(a.href!, { scroll: false }));
                points.push(a.at);
            }
            const focus = selected ? areas.find(a => a.key === selected) : null;
            if (focus && areas.length === 1) {
                // one area: show it with the Central Area for scale
                map.fitBounds(L.latLngBounds([focus.at, LANDMARKS[0].at]).pad(0.35));
            } else if (points.length) {
                map.fitBounds(L.latLngBounds(points).pad(0.18));
            }
        })();
        return () => { gone = true; map?.remove(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    return (
        <div className="relative isolate overflow-hidden rounded-2xl border border-gray-200 bg-[#eef0ea]" style={{ height }}>
            <div ref={box} className="h-full w-full" aria-label="Map of the areas our rooms are in" role="img" />
        </div>
    );
}
