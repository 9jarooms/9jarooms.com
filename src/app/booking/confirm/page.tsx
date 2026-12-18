'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CheckCircle, MapPin, Calendar, XCircle, Loader2, MessageCircle, Phone } from 'lucide-react';
import Link from 'next/link';

// Calendar dates (no timezone): 2026-10-26 must read as 26 Oct everywhere
function fmtStayDate(d: string) {
    return new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

// The guest's own WhatsApp message to us, with everything we need to find their booking. It reaches
// the team even when the email does not (a typo, a closed tab), and opens the chat so the reply with
// the address goes straight through (audit 9 Dec, B3-03).
function waLink(number: string, text: string) {
    return `https://wa.me/${number.replace(/[^0-9]/g, '').replace(/^0/, '234')}?text=${encodeURIComponent(text)}`;
}

export default function BookingConfirmPage() {
    return (
        <Suspense fallback={
            <main className="min-h-screen bg-gray-50 flex items-center justify-center p-3 md:p-8">
                <div className="bg-white rounded-3xl p-8 md:p-12 text-center shadow-lg border border-gray-100 flex flex-col items-center justify-center min-h-[300px] md:min-h-[400px] w-full max-w-xl">
                    <Loader2 className="w-8 h-8 md:w-9 md:h-9 text-green-600 animate-spin" />
                </div>
            </main>
        }>
            <BookingConfirmContent />
        </Suspense>
    );
}

function BookingConfirmContent() {
    const searchParams = useSearchParams();
    // the reference opens this guest's confirmation: keep it, then take it out of the address so it is
    // not shared with analytics or copied along with the link (a refresh still works in this tab)
    const [reference] = useState<string | null>(() => {
        const fromUrl = searchParams.get('reference');
        if (fromUrl) return fromUrl;
        try { return typeof window !== 'undefined' ? sessionStorage.getItem('confirm-ref') : null; } catch { return null; }
    });
    useEffect(() => {
        if (!reference || !window.location.search) return;
        try { sessionStorage.setItem('confirm-ref', reference); } catch { /* ignore */ }
        window.history.replaceState(window.history.state, '', window.location.pathname);
    }, [reference]);

    const [status, setStatus] = useState<'loading' | 'success' | 'failed' | 'error' | 'refund'>('loading');
    const [booking, setBooking] = useState<any>(null);
    const [errorMsg, setErrorMsg] = useState('');
    const [whatsapp, setWhatsapp] = useState('09067779344');

    useEffect(() => {
        if (!reference) {
            setStatus('error');
            setErrorMsg('Your booking details are in your confirmation email. If you cannot find it, message us on WhatsApp.');
            return;
        }

        let isMounted = true;
        let pollCount = 0;
        const maxPolls = 10;

        const verifyBooking = async () => {
            try {
                const res = await fetch(`/api/bookings/verify?reference=${encodeURIComponent(reference)}`);
                const result = await res.json();

                if (!isMounted) return;
                if (typeof result.whatsapp === 'string' && result.whatsapp) setWhatsapp(result.whatsapp);

                if (res.ok && result.status === 'success') {
                    setBooking(result.booking);
                    setStatus('success');
                } else if (res.ok && result.status === 'refund_needed') {
                    setStatus('refund');
                } else if (res.ok && result.status === 'pending') {
                    // Payment still processing at Paystack... poll again
                    pollCount++;
                    if (pollCount < maxPolls) {
                        setTimeout(verifyBooking, 2000); // Wait 2s before checking again
                    } else {
                        setStatus('failed');
                        setErrorMsg('Payment verification is taking too long. If you were charged, please contact support.');
                    }
                } else {
                    setStatus('error');
                    setErrorMsg(result.error || 'Failed to verify booking');
                }
            } catch (err: any) {
                if (!isMounted) return;
                console.error("Verification err:", err);
                setStatus('error');
                setErrorMsg('An error occurred while verifying your payment. Please contact support.');
            }
        };

        verifyBooking();

        return () => { isMounted = false; };
    }, [reference]);

    return (
        <main className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-3 sm:p-4 md:p-8">
            <div className="mb-6 md:mb-8 relative z-10 scale-90 md:scale-100">
                <Link href="/">
                    <img src="/WHITE.jpg" alt="9jaRooms" className="h-8 md:h-10 w-auto" />
                </Link>
            </div>
            <div className="max-w-xl w-full mx-auto">
                    {status === 'loading' && (
                        <div className="bg-white rounded-3xl p-8 md:p-12 text-center shadow-lg border border-gray-100 flex flex-col items-center justify-center min-h-[300px] md:min-h-[400px]">
                            <div className="relative mb-6 md:mb-8">
                                <div className="absolute inset-0 bg-green-100 rounded-full blur-xl scale-150 animate-pulse"></div>
                                <div className="w-16 h-16 md:w-20 md:h-20 bg-green-50 rounded-full flex items-center justify-center relative z-10 mx-auto">
                                    <Loader2 className="w-8 h-8 md:w-9 md:h-9 text-green-600 animate-spin" />
                                </div>
                            </div>
                            <h2 className="text-xl md:text-2xl font-bold text-gray-900 mb-2">Confirming Payment</h2>
                            <p className="text-sm md:text-base text-gray-500 max-w-sm mx-auto">Please wait while we securely verify your payment with Paystack mapping to your booking...</p>
                        </div>
                    )}

                    {status === 'success' && booking && (
                        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden animate-in fade-in zoom-in duration-500">
                            <div className="bg-green-600 p-5 sm:p-6 md:p-10 text-center text-white relative overflow-hidden">
                                <div className="absolute inset-0 bg-[url('/pattern.svg')] opacity-10"></div>
                                <div className="w-12 h-12 md:w-20 md:h-20 bg-white/20 rounded-full flex items-center justify-center mx-auto mb-3 md:mb-6 backdrop-blur-sm relative z-10">
                                    <CheckCircle className="w-6 h-6 md:w-10 md:h-10 text-white" />
                                </div>
                                <h1 className="text-xl sm:text-2xl md:text-3xl font-bold relative z-10">Booking Confirmed!</h1>
                                <p className="text-xs sm:text-sm md:text-base text-green-100 mt-1 md:mt-2 relative z-10">Your payment was successful</p>
                            </div>

                            <div className="p-4 sm:p-5 md:p-8 space-y-5 md:space-y-8">
                                <div>
                                    <h2 className="text-lg sm:text-xl font-bold text-gray-900 mb-2 sm:mb-4">What's Next?</h2>
                                    <p className="text-sm sm:text-base text-gray-600 mb-4 sm:mb-4">
                                        {booking.guest_email ? <>We&apos;ve sent a confirmation email to <strong>{booking.guest_email}</strong> with all the details.</> : <>Your booking reference is <strong>{booking.paystack_reference}</strong>.</>}
                                    </p>
                                    <a href={waLink(whatsapp, `Hi 9jaRooms, I just paid for my booking. Ref ${booking.paystack_reference || ''}, ${booking.guest_name || ''}, ${fmtStayDate(booking.check_in)} to ${fmtStayDate(booking.check_out)}. Please send me the address and check-in details.`)}
                                        target="_blank" rel="noopener noreferrer"
                                        className="mb-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] py-3 text-sm sm:text-base font-semibold text-white hover:bg-[#1ebe5d]">
                                        <MessageCircle size={18} /> Get your address on WhatsApp
                                    </a>
                                    {booking.caretaker?.phone && (
                                        <div className="mb-4 rounded-xl border border-green-200 bg-green-50 p-3 sm:p-4">
                                            <h3 className="text-sm sm:text-base font-semibold text-green-900">{booking.caretaker.name === '9jaRooms' ? 'Contact us' : 'Your caretaker'}</h3>
                                            <p className="mt-0.5 text-base sm:text-lg font-bold text-gray-900">{booking.caretaker.name} · {booking.caretaker.phone}</p>
                                            <p className="mt-1 text-xs sm:text-sm text-green-800 leading-relaxed">Call or WhatsApp for directions, your arrival time or any questions about the room.</p>
                                            <div className="mt-3 flex flex-wrap gap-2">
                                                <a href={`tel:${booking.caretaker.phone}`} className="inline-flex items-center gap-1.5 rounded-full bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800"><Phone size={15} /> Call</a>
                                                <a href={waLink(booking.caretaker.phone, `Hi${booking.caretaker.name === '9jaRooms' ? '' : ` ${booking.caretaker.name}`}, I just booked with 9jaRooms (${booking.guest_name || ''}, ${fmtStayDate(booking.check_in)} to ${fmtStayDate(booking.check_out)}).`)}
                                                    target="_blank" rel="noopener noreferrer"
                                                    className="inline-flex items-center gap-1.5 rounded-full bg-[#25D366] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1ebe5d]"><MessageCircle size={15} /> WhatsApp</a>
                                            </div>
                                        </div>
                                    )}
                                    <div className="bg-green-50 rounded-xl p-3 sm:p-4 border border-green-100">
                                        <h3 className="text-sm sm:text-base font-semibold text-green-900 mb-1 sm:mb-2">Check-in Instructions</h3>
                                        <p className="text-xs sm:text-sm text-green-800 leading-relaxed whitespace-pre-wrap">
                                            {booking.property?.check_in_instructions || (booking.guest_email ? 'Please contact the caretaker on arrival to get your keys.' : 'This stay has ended.')}
                                        </p>
                                    </div>
                                </div>

                                <div className="border-t border-gray-100 pt-5 sm:pt-6 md:pt-8">
                                    <h3 className="text-sm md:text-base font-semibold text-gray-900 mb-3 md:mb-4">Reservation Details</h3>
                                    <div className="space-y-3 sm:space-y-4">
                                        <div className="flex items-start gap-3 sm:gap-4 p-3 sm:p-4 rounded-xl bg-gray-50 border border-gray-100">
                                            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-white flex items-center justify-center shadow-sm shrink-0">
                                                <MapPin className="text-gray-500 w-4 h-4 sm:w-5 sm:h-5" />
                                            </div>
                                            <div>
                                                <p className="text-sm sm:text-base font-medium text-gray-900">{booking.property?.name}</p>
                                                <p className="text-xs sm:text-sm text-gray-500 mt-0.5">{booking.property?.address || 'Tap "Get your address on WhatsApp" above and we will send it straight away.'}</p>
                                            </div>
                                        </div>
                                        
                                        <div className="flex items-start gap-3 sm:gap-4 p-3 sm:p-4 rounded-xl bg-gray-50 border border-gray-100">
                                            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-white flex items-center justify-center shadow-sm shrink-0">
                                                <Calendar className="text-gray-500 w-4 h-4 sm:w-5 sm:h-5" />
                                            </div>
                                            <div>
                                                <p className="text-sm sm:text-base font-medium text-gray-900">
                                                    {fmtStayDate(booking.check_in)} — {fmtStayDate(booking.check_out)}
                                                </p>
                                                <div className="text-[11px] sm:text-sm text-gray-500 mt-1 flex flex-col sm:flex-row sm:flex-wrap gap-x-4 gap-y-0.5 sm:gap-y-1">
                                                    {booking.property?.check_in_time && <span>Check-in: {booking.property.check_in_time}</span>}
                                                    {booking.property?.check_out_time && <span>Check-out: {booking.property.check_out_time}</span>}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <div className="flex flex-col sm:flex-row gap-2 sm:gap-4 pt-1">
                                    <Link href="/" className="flex-1 bg-gray-900 hover:bg-gray-800 text-white text-center py-2.5 sm:py-3.5 rounded-xl text-xs sm:text-base font-medium transition-colors">
                                        Return Home
                                    </Link>
                                    <Link href="/properties" className="flex-1 bg-white hover:bg-gray-50 border border-gray-200 text-gray-900 text-center py-2.5 sm:py-3.5 rounded-xl text-xs sm:text-base font-medium transition-colors">
                                        Book Another
                                    </Link>
                                </div>
                            </div>
                        </div>
                    )}

                    {status === 'refund' && (
                        <div className="text-center py-10 px-6">
                            <h2 className="text-2xl font-bold text-gray-900 mb-3">We received your payment, but the room is no longer free</h2>
                            <p className="text-gray-600 max-w-md mx-auto">Your payment came in after the time to pay had ended, and the room had already been booked. We are sorry. Our team has been alerted and will offer you another room or refund you in full today.</p>
                            <a href={waLink(whatsapp, `Hi 9jaRooms, I paid${reference ? ` (ref ${reference})` : ''} but the page says the room is no longer free. Please help.`)}
                                target="_blank" rel="noopener noreferrer"
                                className="mx-auto mt-6 inline-flex items-center justify-center gap-2 rounded-xl bg-[#25D366] px-6 py-3 font-semibold text-white hover:bg-[#1ebe5d]">
                                <MessageCircle size={18} /> Message us on WhatsApp now
                            </a>
                        </div>
                    )}
                    {(status === 'failed' || status === 'error') && (
                        <div className="bg-white rounded-3xl p-8 md:p-12 text-center shadow-lg border border-red-100 flex flex-col items-center justify-center min-h-[300px] md:min-h-[400px]">
                            <div className="w-16 h-16 md:w-20 md:h-20 bg-red-50 rounded-full flex items-center justify-center mx-auto mb-4 md:mb-6">
                                <XCircle className="w-8 h-8 md:w-10 md:h-10 text-red-500" />
                            </div>
                            <h1 className="text-xl md:text-2xl font-bold text-gray-900 mb-2 md:mb-3">
                                {status === 'failed' ? 'Payment Failed' : 'Verification Issue'}
                            </h1>
                            <p className="text-sm md:text-base text-gray-500 mb-4 max-w-sm mx-auto">{errorMsg}</p>
                            <a href={waLink(whatsapp, `Hi 9jaRooms, I tried to pay for a booking${reference ? ` (ref ${reference})` : ''} and need help.`)}
                                target="_blank" rel="noopener noreferrer"
                                className="mb-6 md:mb-8 inline-flex items-center gap-2 rounded-full bg-[#25D366] px-5 py-2.5 text-sm font-semibold text-white">
                                <MessageCircle size={16} /> Message us on WhatsApp
                            </a>
                            <Link href="/properties" className="bg-gray-900 text-white px-6 md:px-8 py-2.5 md:py-3 rounded-full text-sm md:text-base font-medium hover:bg-gray-800 transition-colors">
                                Return to Properties
                            </Link>
                        </div>
                    )}
            </div>
        </main>
    );
}
