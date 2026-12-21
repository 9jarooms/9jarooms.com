'use client';

import { Suspense, useEffect, useState } from 'react';
import { trackPixel } from '@/lib/meta-pixel';
import { useSearchParams } from 'next/navigation';
import { CheckCircle, MapPin, Calendar, XCircle, Loader2, MessageCircle, Phone, Navigation, Copy, Check } from 'lucide-react';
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

// What the map app is asked to find: the full address, with the city if the address leaves it out.
function mapQuery(p: { address?: string | null; city?: string | null }) {
    const a = String(p.address || '').trim(), city = String(p.city || 'Abuja').trim();
    return a.toLowerCase().includes(city.toLowerCase()) ? a : `${a}, ${city}`;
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
    const [copied, setCopied] = useState(false);
    const copyAddress = async (text: string) => {
        try { await navigator.clipboard.writeText(text); } catch {
            // older phones: select-and-copy through a hidden field
            const t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
            document.body.appendChild(t); t.select(); try { document.execCommand('copy'); } catch { /* ignore */ } t.remove();
        }
        setCopied(true); setTimeout(() => setCopied(false), 2500);
    };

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
                    // Meta Purchase, once per booking; the server sends the same event id (lib/meta-capi.ts)
                    const b = result.booking;
                    if (b?.id && b.total_amount != null) {
                        const key = `px-purchase-${b.id}`;
                        let sent = false;
                        try { sent = !!localStorage.getItem(key); localStorage.setItem(key, '1'); } catch { /* ignore */ }
                        if (!sent) trackPixel('Purchase', { value: Math.round(Number(b.total_amount)), currency: 'NGN', num_items: Number(b.nights) || 1 }, `purchase-${b.id}`);
                    }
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
                            <div className="bg-green-600 p-5 sm:p-6 md:p-8 text-center text-white relative overflow-hidden">
                                <div className="absolute inset-0 bg-[url('/pattern.svg')] opacity-10"></div>
                                <div className="w-12 h-12 md:w-16 md:h-16 bg-white/20 rounded-full flex items-center justify-center mx-auto mb-3 md:mb-4 backdrop-blur-sm relative z-10">
                                    <CheckCircle className="w-6 h-6 md:w-8 md:h-8 text-white" />
                                </div>
                                <h1 className="text-xl sm:text-2xl md:text-3xl font-bold relative z-10">Booking Confirmed!</h1>
                                <p className="text-xs sm:text-sm md:text-base text-green-100 mt-1 md:mt-2 relative z-10">Your payment was successful. Everything you need is on this page.</p>
                            </div>

                            <div className="p-4 sm:p-5 md:p-8 space-y-4 md:space-y-5">
                                {/* the address: the first thing a guest needs, shown here in full (owner, 18 Dec 2026) */}
                                {booking.property?.address ? (
                                    <div className="rounded-2xl border-2 border-green-600 bg-green-50 p-4 sm:p-5">
                                        <p className="flex items-center gap-1.5 text-[11px] sm:text-xs font-bold uppercase tracking-widest text-green-700"><MapPin size={14} /> Address</p>
                                        <p className="mt-2 text-lg sm:text-xl font-bold leading-snug text-gray-900">{booking.property.address}</p>
                                        <p className="mt-1 text-sm text-gray-600">{[booking.property.name, booking.room?.unit_code ? `Room ${booking.room.unit_code}` : booking.room?.name].filter(Boolean).join(' · ')}</p>
                                        <div className="mt-4 grid grid-cols-2 gap-2">
                                            <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery(booking.property))}`} target="_blank" rel="noopener noreferrer"
                                                className="flex items-center justify-center gap-1.5 rounded-xl bg-green-700 px-3 py-3 text-sm font-semibold text-white hover:bg-green-800"><Navigation size={16} /> Open in Maps</a>
                                            <button type="button" onClick={() => copyAddress(booking.property.address)}
                                                className="flex items-center justify-center gap-1.5 rounded-xl border border-green-700 bg-white px-3 py-3 text-sm font-semibold text-green-800 hover:bg-green-100">
                                                {copied ? <><Check size={16} /> Copied</> : <><Copy size={16} /> Copy address</>}
                                            </button>
                                        </div>
                                    </div>
                                ) : (
                                    <a href={waLink(whatsapp, `Hi 9jaRooms, I just paid for my booking. Ref ${booking.paystack_reference || ''}, ${booking.guest_name || ''}, ${fmtStayDate(booking.check_in)} to ${fmtStayDate(booking.check_out)}. Please send me the address.`)}
                                        target="_blank" rel="noopener noreferrer"
                                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] py-3 text-sm sm:text-base font-semibold text-white hover:bg-[#1ebe5d]">
                                        <MessageCircle size={18} /> Get your address on WhatsApp
                                    </a>
                                )}

                                {booking.caretaker?.phone && (
                                    <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-5">
                                        <p className="flex items-center gap-1.5 text-[11px] sm:text-xs font-bold uppercase tracking-widest text-gray-500"><Phone size={14} /> {booking.caretaker.name === '9jaRooms' ? 'Contact us' : 'Your caretaker'}</p>
                                        <p className="mt-2 text-lg sm:text-xl font-bold text-gray-900">{booking.caretaker.name} · {booking.caretaker.phone}</p>
                                        <p className="mt-1 text-sm text-gray-600 leading-relaxed">{booking.caretaker.name === '9jaRooms' ? 'Call or WhatsApp us' : 'They hand you the keys. Call or WhatsApp them'} when you are on your way, or for directions.</p>
                                        <div className="mt-3 grid grid-cols-2 gap-2">
                                            <a href={`tel:${booking.caretaker.phone}`} className="flex items-center justify-center gap-1.5 rounded-xl bg-gray-900 px-3 py-3 text-sm font-semibold text-white hover:bg-gray-800"><Phone size={16} /> Call</a>
                                            <a href={waLink(booking.caretaker.phone, `Hi${booking.caretaker.name === '9jaRooms' ? '' : ` ${booking.caretaker.name}`}, I just booked with 9jaRooms (${booking.guest_name || ''}, ${fmtStayDate(booking.check_in)} to ${fmtStayDate(booking.check_out)}).`)}
                                                target="_blank" rel="noopener noreferrer"
                                                className="flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-3 text-sm font-semibold text-white hover:bg-[#1ebe5d]"><MessageCircle size={16} /> WhatsApp</a>
                                        </div>
                                    </div>
                                )}

                                <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-5">
                                    <p className="flex items-center gap-1.5 text-[11px] sm:text-xs font-bold uppercase tracking-widest text-gray-500"><Calendar size={14} /> Your stay</p>
                                    <dl className="mt-2 divide-y divide-gray-100 text-sm sm:text-base">
                                        <div className="flex justify-between gap-4 py-2"><dt className="text-gray-500">Check-in</dt><dd className="text-right font-semibold text-gray-900">{fmtStayDate(booking.check_in)}{booking.property?.check_in_time ? <span className="block text-xs sm:text-sm font-normal text-gray-500">from {booking.property.check_in_time}</span> : null}</dd></div>
                                        <div className="flex justify-between gap-4 py-2"><dt className="text-gray-500">Check-out</dt><dd className="text-right font-semibold text-gray-900">{fmtStayDate(booking.check_out)}{booking.property?.check_out_time ? <span className="block text-xs sm:text-sm font-normal text-gray-500">by {booking.property.check_out_time}</span> : null}</dd></div>
                                        {booking.nights ? <div className="flex justify-between gap-4 py-2"><dt className="text-gray-500">Nights</dt><dd className="font-semibold text-gray-900">{booking.nights}</dd></div> : null}
                                        {booking.total_amount ? <div className="flex justify-between gap-4 py-2"><dt className="text-gray-500">Paid for the room</dt><dd className="font-semibold text-gray-900">₦{Math.round(Number(booking.total_amount)).toLocaleString('en-NG')}</dd></div> : null}
                                        {booking.paystack_reference ? <div className="flex justify-between gap-4 py-2"><dt className="text-gray-500">Reference</dt><dd className="break-all text-right text-xs sm:text-sm font-medium text-gray-700">{booking.paystack_reference}</dd></div> : null}
                                    </dl>
                                </div>

                                {booking.property?.check_in_instructions && (
                                    <div className="bg-green-50 rounded-2xl p-4 sm:p-5 border border-green-100">
                                        <h3 className="text-sm sm:text-base font-semibold text-green-900 mb-1 sm:mb-2">Check-in instructions</h3>
                                        <p className="text-xs sm:text-sm text-green-800 leading-relaxed whitespace-pre-wrap">{booking.property.check_in_instructions}</p>
                                    </div>
                                )}

                                <p className="text-xs sm:text-sm text-gray-500 leading-relaxed">
                                    {booking.guest_email ? <>We also emailed these details to <strong className="text-gray-700">{booking.guest_email}</strong>. If you cannot see it, check your Spam folder. </> : null}
                                    Take a screenshot of this page so you have the address with you.
                                </p>

                                <div className="flex flex-col sm:flex-row gap-2 sm:gap-4 pt-1">
                                    <a href={waLink(whatsapp, `Hi 9jaRooms, I have a question about my booking. Ref ${booking.paystack_reference || ''}, ${booking.guest_name || ''}.`)} target="_blank" rel="noopener noreferrer"
                                        className="flex-1 bg-white hover:bg-gray-50 border border-gray-200 text-gray-900 text-center py-2.5 sm:py-3.5 rounded-xl text-xs sm:text-base font-medium transition-colors">
                                        Need help? Message 9jaRooms
                                    </a>
                                    <Link href="/" className="flex-1 bg-gray-900 hover:bg-gray-800 text-white text-center py-2.5 sm:py-3.5 rounded-xl text-xs sm:text-base font-medium transition-colors">
                                        Return Home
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
                            <Link href="/rooms" className="bg-gray-900 text-white px-6 md:px-8 py-2.5 md:py-3 rounded-full text-sm md:text-base font-medium hover:bg-gray-800 transition-colors">
                                See our rooms
                            </Link>
                        </div>
                    )}
            </div>
        </main>
    );
}
