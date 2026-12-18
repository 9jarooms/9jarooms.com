'use client';

import { useEffect, useRef, useState } from 'react';

// The sales video at the top of the page: plays muted by itself, and the first tap starts it again
// with sound (the same behaviour as the Urban Kinetics /v2 template this page is built from).
export default function LpVideo({ src, poster, accent }: { src: string; poster: string; accent: string }) {
    const ref = useRef<HTMLVideoElement>(null);
    const [sound, setSound] = useState(false);
    const [paused, setPaused] = useState(false);
    const [at, setAt] = useState(0);
    // the video starts downloading only once the page itself has loaded and answers taps: on slow
    // phone data it used to take the connection first, and the booking calendar waited behind it
    const [go, setGo] = useState(false);
    useEffect(() => {
        const start = () => setTimeout(() => setGo(true), 400);
        if (document.readyState === 'complete') start(); else window.addEventListener('load', start, { once: true });
        return () => window.removeEventListener('load', start);
    }, []);

    const tap = () => {
        const v = ref.current;
        if (!v) return;
        if (!go) { v.src = src; setGo(true); }
        if (!sound) {
            v.muted = false;
            v.currentTime = 0;
            v.play().catch(() => { });
            setSound(true);
            setPaused(false);
            return;
        }
        if (v.paused) { v.play().catch(() => { }); setPaused(false); } else { v.pause(); setPaused(true); }
    };

    return (
        <div className="relative mx-auto w-full max-w-[320px] overflow-hidden rounded-xl bg-black shadow-[0_18px_40px_rgba(0,0,0,0.22)]">
            <video ref={ref} src={go ? src : undefined} poster={poster} muted autoPlay loop playsInline preload="none" onClick={tap}
                onTimeUpdate={e => { const v = e.currentTarget; setAt(v.duration ? v.currentTime / v.duration : 0); }}
                className="block aspect-[9/16] w-full cursor-pointer object-cover" />
            {(!sound || paused) && (
                <button type="button" onClick={tap} className="absolute inset-0 flex items-center justify-center">
                    <span className="rounded-full bg-black/80 px-5 py-2.5 lp-d text-[1.05rem] font-bold uppercase tracking-wide text-white">
                        {sound ? 'Tap to play' : 'Tap for sound'}
                    </span>
                </button>
            )}
            <div className="absolute inset-x-0 bottom-0 h-1 bg-white/25"><div className="h-full" style={{ width: `${at * 100}%`, background: accent }} /></div>
        </div>
    );
}
