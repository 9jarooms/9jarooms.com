import { createServerClient } from '@/lib/supabase/server';
import { notFound, redirect } from 'next/navigation';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { paystackFee, withFee } from '@/lib/booking/paystack-fee';
import { Clock, CreditCard, Shield, RefreshCw } from 'lucide-react';

interface Props {
    params: Promise<{ id: string }>;
}

export default async function BookingPayPage({ params }: Props) {
    const { id } = await params;
    // the id is the secret here: guests are not signed in, so the server reads it (private fields are never rendered)
    const { createAdminClient } = await import('@/lib/supabase/server');
    const supabase = createAdminClient();

    const { data: booking } = await supabase
        .from('bookings')
        .select('*, room:rooms(name), property:properties(name, address)')
        .eq('id', id)
        .single();

    if (!booking) notFound();

    // A paid booking only says so: a booking id alone must never lead to the guest's details
    // (the guest already has their confirmation page and email).
    // only an unpaid lock that is still running can be paid here (no paying for a room that was let go)
    const active = booking.status === 'pending' && (!booking.expires_at || new Date(booking.expires_at).getTime() > Date.now());

    // the link charges the room price plus Paystack's fee (the guest pays it)
    const linkPrice = Number(booking.link_amount ?? booking.total_amount);
    const formatPrice = (price: number) =>
        new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN' }).format(price);

    // If paystack URL is missing, try to regenerate it
    const hasPaymentUrl = !!booking.paystack_authorization_url;

    return (
        <>
            <Header />
            <main className="min-h-screen bg-gray-50 pt-24 pb-12 px-4">
                <div className="max-w-2xl mx-auto">
                    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                        {/* Header */}
                        <div className="bg-green-50 p-8 text-center border-b border-green-100">
                            <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4 text-green-600">
                                <CreditCard size={32} />
                            </div>
                            <h1 className="text-2xl font-bold text-gray-900">Complete Your Booking</h1>
                            <p className="text-gray-500 mt-2">You're one step away from your stay</p>
                        </div>

                        {/* Details */}
                        <div className="p-8 space-y-6">
                            <div className="space-y-4">
                                <div className="flex justify-between py-2 border-b border-gray-50">
                                    <span className="text-gray-500">Property</span>
                                    <span className="font-semibold text-gray-900">{(booking as any).property?.name}</span>
                                </div>
                                <div className="flex justify-between py-2 border-b border-gray-50">
                                    <span className="text-gray-500">Room</span>
                                    <span className="font-semibold text-gray-900">{(booking as any).room?.name}</span>
                                </div>
                                <div className="flex justify-between py-2 border-b border-gray-50">
                                    <span className="text-gray-500">Dates</span>
                                    <span className="font-semibold text-gray-900">
                                        {booking.check_in} — {booking.check_out} ({booking.nights} nights)
                                    </span>
                                </div>
                                <div className="flex justify-between py-2 border-b border-gray-50">
                                    <span className="text-gray-500">Room price</span>
                                    <span className="font-semibold text-gray-900">{formatPrice(linkPrice)}</span>
                                </div>
                                <div className="flex justify-between py-2 border-b border-gray-50">
                                    <span className="text-gray-500">Payment fee (Paystack)</span>
                                    <span className="font-semibold text-gray-900">{formatPrice(paystackFee(linkPrice))}</span>
                                </div>
                                <div className="flex justify-between py-2 border-b border-gray-50">
                                    <span className="text-gray-500">You pay</span>
                                    <span className="font-bold text-green-600 text-lg">{formatPrice(withFee(linkPrice))}</span>
                                </div>
                            </div>

                            <div className="bg-amber-50 border border-amber-100 rounded-xl p-4 flex gap-3 text-sm text-amber-800">
                                <Clock className="shrink-0" size={20} />
                                <p>Please complete payment within 20 minutes to secure your reservation. This link expires soon.</p>
                            </div>

                            {!active ? (
                                <div className="text-center text-gray-700 bg-gray-50 p-4 rounded-xl border border-gray-200">
                                    <p className="font-medium mb-1">This payment link is no longer active</p>
                                    <p className="text-sm text-gray-500">{['paid', 'confirmed', 'checked_in', 'completed'].includes(booking.status)
                                        ? 'This booking is already confirmed. Nothing more to pay here.'
                                        : 'The time to pay has passed and the room was released. Please contact 9jaRooms on WhatsApp to book again.'}</p>
                                </div>
                            ) : hasPaymentUrl ? (
                                <a
                                    href={booking.paystack_authorization_url}
                                    className="block w-full bg-green-500 hover:bg-green-600 text-white text-center font-bold py-4 rounded-xl transition-all shadow-md hover:shadow-lg transform hover:-translate-y-0.5"
                                >
                                    Pay {formatPrice(withFee(linkPrice))} Now
                                </a>
                            ) : (
                                <div className="space-y-3">
                                    <div className="text-center text-red-600 bg-red-50 p-4 rounded-xl border border-red-100">
                                        <p className="font-medium mb-1">Payment link could not be generated</p>
                                        <p className="text-sm text-red-500">This is usually a temporary issue. Please try refreshing or contact support.</p>
                                    </div>
                                    <a
                                        href={`/booking/pay/${id}`}
                                        className="flex items-center justify-center gap-2 w-full bg-gray-900 hover:bg-gray-800 text-white text-center font-semibold py-3 rounded-xl transition-all"
                                    >
                                        <RefreshCw size={16} />
                                        Retry Payment
                                    </a>
                                </div>
                            )}

                            <div className="flex items-center justify-center gap-2 text-xs text-gray-400 mt-4">
                                <Shield size={12} />
                                <span>Secured by Paystack</span>
                            </div>
                        </div>
                    </div>
                </div>
            </main>
            <Footer />
        </>
    );
}
