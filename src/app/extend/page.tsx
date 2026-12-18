import type { Metadata } from 'next';
import { Suspense } from 'react';
import Header from '@/components/Header';
import ExtendClient from './ExtendClient';

// The guest's own page for staying longer: reference + phone number, how many more nights, pay.
// See lib/booking/extend.ts and /api/extend.
export const metadata: Metadata = {
    title: 'Extend your stay | 9jaRooms',
    description: 'Staying longer? Extend your 9jaRooms stay online with your booking reference.',
    robots: { index: false, follow: false },
};

export default function ExtendPage() {
    return (
        <>
            <Header />
            <main className="min-h-screen bg-gray-50 px-4 pb-16 pt-28">
                <div className="mx-auto w-full max-w-md">
                    <Suspense fallback={null}>
                        <ExtendClient />
                    </Suspense>
                </div>
            </main>
        </>
    );
}
