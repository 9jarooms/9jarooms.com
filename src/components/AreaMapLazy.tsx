'use client';

import dynamic from 'next/dynamic';
import type { MapArea } from '@/components/AreaMap';

// The map needs the browser (Leaflet), so it loads on the page after the rest; a calm box holds its place.
const AreaMap = dynamic(() => import('@/components/AreaMap'), {
    ssr: false,
    loading: () => <div className="animate-pulse rounded-2xl border border-gray-200 bg-[#eef0ea]" style={{ height: 300 }} />,
});

export default function AreaMapLazy(props: { areas: MapArea[]; selected?: string | null; height?: number }) {
    return <AreaMap {...props} />;
}
