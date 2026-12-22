'use client';

import { paystackFee, withFee } from '@/lib/booking/paystack-fee';
import { useState, useMemo, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';
import { createClient } from '@/lib/supabase/client';
import {
    MapPin,
    Users,
    Clock,
    Wifi,
    Wind,
    Tv,
    Car,
    Shield,
    Dumbbell,
    Waves,
    Zap,
    Check,
    ChevronRight,
    Copy,
    CheckCircle,
    Phone,
    MessageCircle,
    Tag,
    CalendarDays,
    Sparkles,
    ShieldCheck,
    Lock,
} from 'lucide-react';
import { emailSuggestion, phoneDigits, applyDiscount, CALENDAR_DAYS, appliedRules } from '@/lib/booking/limits';
import BookingCalendar from '@/components/BookingCalendar';
import { trackConversion, CONVERSION_CONTACT } from '@/lib/gtag';
import PropertyGallery from '@/components/PropertyGallery';
import PropertyCard from '@/components/PropertyCard';
import type { Property, Room, Availability, DiscountRule } from '@/types/database';
import { computeOptions, type ApartmentLite, type RoomLite } from '@/lib/booking/options';

const amenityIconMap: Record<string, React.ReactNode> = {
    'WiFi': <Wifi size={20} strokeWidth={1.5} />,
    'AC': <Wind size={20} strokeWidth={1.5} />,
    'Smart TV': <Tv size={20} strokeWidth={1.5} />,
    'TV': <Tv size={20} strokeWidth={1.5} />,
    'Parking': <Car size={20} strokeWidth={1.5} />,
    'Security': <Shield size={20} strokeWidth={1.5} />,
    'Gym': <Dumbbell size={20} strokeWidth={1.5} />,
    'Pool': <Waves size={20} strokeWidth={1.5} />,
    'Power Backup': <Zap size={20} strokeWidth={1.5} />,
};

// Find the best applicable discount rule given number of nights
function getBestDiscount(rules: DiscountRule[] | null, nights: number): DiscountRule | null {
    if (!rules || rules.length === 0 || nights <= 0) return null;
    // Sort descending by min_nights and find the first one that qualifies
    const sorted = [...rules].sort((a, b) => b.min_nights - a.min_nights);
    return sorted.find(r => nights >= r.min_nights) || null;
}

// Find the next discount rule the user could qualify for (nudge)
function getNextDiscount(rules: DiscountRule[] | null, nights: number): DiscountRule | null {
    if (!rules || rules.length === 0 || nights <= 0) return null;
    const sorted = [...rules].sort((a, b) => a.min_nights - b.min_nights);
    return sorted.find(r => nights < r.min_nights && r.min_nights - nights <= 10) || null;
}

function formatDiscountText(rule: DiscountRule): string {
    if (rule.discount_percent) return `${rule.discount_percent}% off`;
    if (rule.discount_amount) return `₦${new Intl.NumberFormat('en-NG').format(rule.discount_amount)} off`;
    return '';
}

interface Props {
    property: Property;
    rooms: Room[];
    availability: Availability[];
    unavailable?: string[];
    typeRoomNights?: Record<string, string[][]>;   // pooled types: each room's booked nights (no ids)
    isApartment?: boolean;
    wholeApartmentPrice?: number | null;
    twoBedPrice?: number | null;
    duplexData?: {
        units: { duplexNo: string; roomIds: string[] }[];
        unavailable: string[];
        threeBedPrice: number | null;
        twoBedPrice: number | null;
    } | null;
    contactPhone?: string;
    contactWhatsapp?: string;
    similarProperties?: any[];
    // the booking form and Pay button: online booking is on (or an admin is testing it) and the listing has an address
    canBook?: boolean;
    onlineOpen?: boolean;
}

export default function PropertyDetailClient({ property, rooms, availability, unavailable = [], typeRoomNights = {}, isApartment = false, wholeApartmentPrice = null, twoBedPrice = null, duplexData = null, contactPhone, contactWhatsapp, similarProperties = [], canBook = false, onlineOpen = false }: Props) {
    const router = useRouter();
    const [selectedRoom, setSelectedRoom] = useState<Room | null>(rooms.length === 1 && !isApartment ? rooms[0] : null);
    const [selectedOptionKey, setSelectedOptionKey] = useState<string | null>(null);
    const [bookingMode, setBookingMode] = useState<'single' | 'two_bed' | 'whole'>('single');
    // Duplex bundle selection ('whole' = 3-bed, 'two_bed' = 2-bed), pooled properties only
    const [selectedDuplex, setSelectedDuplex] = useState<'whole' | 'two_bed' | null>(null);
    const [checkIn, setCheckIn] = useState<Date | null>(null);
    const [checkOut, setCheckOut] = useState<Date | null>(null);
    const [guestName, setGuestName] = useState('');
    const [guestEmail, setGuestEmail] = useState('');
    const [guestPhone, setGuestPhone] = useState('');
    const [isBooking, setIsBooking] = useState(false);
    const [showBookingForm, setShowBookingForm] = useState(false);
    const [error, setError] = useState('');
    const [bookingSuccess, setBookingSuccess] = useState(false);
    const [copied, setCopied] = useState(false);
    const [marketingConsent, setMarketingConsent] = useState(false);
    // the server's price and availability for a room type and these dates (the same numbers Paystack will charge)
    const [quote, setQuote] = useState<{ available: boolean; total: number; message?: string } | null>(null);
    const [quoteFor, setQuoteFor] = useState('');
    // a new price the server gave for one exact choice (room + dates); any other choice ignores it
    const [newPrice, setNewPrice] = useState<{ key: string; total: number } | null>(null);

    // the extend page sends a guest who is already in the house here with ext=1: they may start today
    const [staying, setStaying] = useState(false);

    // A caretaker's shared link carries the dates: /property/<id>?in=YYYY-MM-DD&out=YYYY-MM-DD
    useEffect(() => {
        const q = new URLSearchParams(window.location.search);
        if (q.get('ext') === '1') setStaying(true);
        const inStr = q.get('in');
        const outStr = q.get('out');
        if (!inStr || !outStr || !/^\d{4}-\d{2}-\d{2}$/.test(inStr) || !/^\d{4}-\d{2}-\d{2}$/.test(outStr)) return;
        const ci = new Date(inStr + 'T00:00:00');
        const co = new Date(outStr + 'T00:00:00');
        const today = new Date(); today.setHours(0, 0, 0, 0);
        if (ci < today || co <= ci) return;
        setCheckIn(ci);
        setCheckOut(co);
        // a room-group page (/rooms/<group>) also says which room type: ?type=<room type id>
        const type = q.get('type');
        const room = type ? rooms.find(r => r.id === type) : null;
        if (room) setSelectedRoom(room);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const fetchUserForPrefill = async () => {
            try {
                const supabase = createClient();
                const { data: { session } } = await supabase.auth.getSession();
                if (session?.user) {
                    const meta = session.user.user_metadata;
                    if (meta) {
                        if (meta.first_name && meta.last_name) {
                            setGuestName(`${meta.first_name} ${meta.last_name}`);
                        } else if (meta.name) {
                            setGuestName(meta.name);
                        }
                        if (meta.phone) {
                            setGuestPhone(meta.phone);
                        }
                    }
                    if (session.user.email) {
                        setGuestEmail(session.user.email);
                    }
                }
            } catch (err) {
                console.error("Failed to fetch user for prefill:", err);
            }
        };
        fetchUserForPrefill();

        // Fire page_view event
        fetch('/api/analytics/event', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event_type: 'page_view', property_id: property.id }),
        }).catch(() => {});
    }, [property.id]);

    const trackEvent = (event_type: string) => {
        fetch('/api/analytics/event', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event_type, property_id: property.id }),
        }).catch(() => {});
    };

    const pricePerNight = selectedRoom?.price_per_night || property.price_per_night;
    const nights = checkIn && checkOut
        ? Math.ceil((checkOut.getTime() - checkIn.getTime()) / (1000 * 60 * 60 * 24))
        : 0;
    const subtotal = pricePerNight * nights;

    // Discount calculations
    // only the long-stay rules for the kind of room chosen, and only the ones the booking system applies
    const discountRules: DiscountRule[] | null = (() => { const r = appliedRules(property.discount_rules, isApartment ? null : selectedRoom?.id) as DiscountRule[]; return r.length ? r : null; })();
    const appliedDiscount = getBestDiscount(discountRules, nights);
    const nextDiscount = getNextDiscount(discountRules, nights);

    const discountAmount = useMemo(() => {
        if (!appliedDiscount) return 0;
        if (appliedDiscount.discount_percent) return Math.round(subtotal * appliedDiscount.discount_percent / 100);
        if (appliedDiscount.discount_amount) return appliedDiscount.discount_amount;
        return 0;
    }, [appliedDiscount, subtotal]);

    const totalAmount = subtotal - discountAmount;

    const formatPrice = (price: number) =>
        new Intl.NumberFormat('en-NG').format(price);

    // --- Apartment booking options (single / 2-bed / whole) ---
    const unavailableSet = useMemo(() => new Set(unavailable), [unavailable]);

    const stayDates = useMemo(() => {
        if (!checkIn || !checkOut) return [] as string[];
        const out: string[] = [];
        const current = new Date(checkIn);
        while (current < checkOut) {
            out.push(format(current, 'yyyy-MM-dd'));
            current.setDate(current.getDate() + 1);
        }
        return out;
    }, [checkIn, checkOut]);

    const apartmentOptions = useMemo(() => {
        if (!isApartment || !checkIn || !checkOut || stayDates.length === 0) return [];
        const apt: ApartmentLite = {
            id: property.id,
            is_apartment: true,
            property_price: property.price_per_night,
            whole_apartment_price: wholeApartmentPrice,
            two_bed_price: twoBedPrice,
            rooms: rooms.map<RoomLite>((r) => ({
                id: r.id,
                name: r.name,
                room_type: (r as unknown as { room_type: string | null }).room_type ?? null,
                price_per_night: r.price_per_night ?? property.price_per_night,
            })),
        };
        return computeOptions(
            apt,
            unavailableSet,
            format(checkIn, 'yyyy-MM-dd'),
            format(checkOut, 'yyyy-MM-dd'),
            stayDates,
        );
    }, [isApartment, checkIn, checkOut, stayDates, unavailableSet, property.id, property.price_per_night, wholeApartmentPrice, twoBedPrice, rooms]);

    const selectedOption = apartmentOptions.find((o) => o.key === selectedOptionKey) || null;

    // For the apartment calendar, only grey out a date when EVERY room is blocked
    // (i.e. no option — single/2-bed/whole — could be booked). Per-option
    // availability is surfaced in the chooser below.
    const apartmentCalendarAvailability = useMemo<Availability[]>(() => {
        if (!isApartment || rooms.length === 0) return [];
        const byDate: Record<string, { total: number; blocked: number }> = {};
        for (const a of availability) {
            if (!byDate[a.date]) byDate[a.date] = { total: rooms.length, blocked: 0 };
            if (a.status !== 'available') byDate[a.date].blocked += 1;
        }
        return Object.entries(byDate)
            .filter(([, v]) => v.blocked >= rooms.length)
            .map(([date]) => ({ id: date, room_id: property.id, date, status: 'booked' as const, booking_id: null }));
    }, [isApartment, rooms.length, availability, property.id]);

    // --- Duplex bundle options (Kaura: 3-bed / 2-bed whole units) ---
    const hasDuplex = !!duplexData && duplexData.units.length > 0 &&
        (duplexData.threeBedPrice != null || duplexData.twoBedPrice != null);
    const duplexUnavailableSet = useMemo(() => new Set(duplexData?.unavailable || []), [duplexData]);

    // Is at least one whole duplex free for every selected night?
    const duplexAvailable = useMemo(() => {
        if (!hasDuplex || stayDates.length === 0) return false;
        return duplexData!.units.some(u =>
            u.roomIds.every(rid => stayDates.every(d => !duplexUnavailableSet.has(`${rid}|${d}`)))
        );
    }, [hasDuplex, duplexData, stayDates, duplexUnavailableSet]);

    // Grey out a calendar date only when NO whole unit is free that night.
    const duplexCalendarAvailability = useMemo<Availability[]>(() => {
        if (!hasDuplex) return [];
        const allDates = [...new Set(duplexData!.unavailable.map(k => k.split('|')[1]))];
        const blocked: Availability[] = [];
        for (const date of allDates) {
            const anyFree = duplexData!.units.some(u =>
                u.roomIds.every(rid => !duplexUnavailableSet.has(`${rid}|${date}`))
            );
            if (!anyFree) blocked.push({ id: date, room_id: property.id, date, status: 'booked' as const, booking_id: null });
        }
        return blocked;
    }, [hasDuplex, duplexData, duplexUnavailableSet, property.id]);

    const duplexUnitPrice = selectedDuplex === 'whole'
        ? (duplexData?.threeBedPrice ?? 0)
        : selectedDuplex === 'two_bed'
            ? (duplexData?.twoBedPrice ?? 0)
            : 0;
    const duplexTotal = duplexUnitPrice * nights;
    // whole-flat label follows the flat's size: 3 rooms = "3-Bed Duplex" (Kaura), 2 rooms = "2-Bed Flat"
    const flatRooms = duplexData?.units[0]?.roomIds.length ?? 3;
    const wholeLabel = flatRooms >= 3 ? `${flatRooms}-Bed Duplex` : `${flatRooms}-Bed Flat`;
    const duplexLabel = selectedDuplex === 'whole' ? wholeLabel : selectedDuplex === 'two_bed' ? '2-Bed Duplex' : '';

    const canEnquire = !!checkIn && !!checkOut && nights > 0 && (
        isApartment ? !!selectedOption :
            selectedDuplex ? duplexAvailable :
                !!selectedRoom
    );

    const roomTypeLabel: Record<string, string> = {
        big_balcony: 'Big balcony',
        regular_balcony: 'Balcony',
        no_balcony: 'No balcony',
    };

    const roomAvailability = selectedRoom
        ? availability.filter((a) => a.room_id === selectedRoom.id)
        : [];

    const handleDateSelect = (ci: Date, co: Date) => {
        setCheckIn(ci);
        setCheckOut(co);
        setError('');
        if (co) trackEvent('dates_selected');
    };

    // A pooled room type: ask the server for the exact price and whether ONE room is free for every
    // night (the calendar only greys nights when every room is taken). Plain rooms keep the page maths.
    const quoteKey = !isApartment && !selectedDuplex && selectedRoom && checkIn && checkOut
        ? `${selectedRoom.id}|${format(checkIn, 'yyyy-MM-dd')}|${format(checkOut, 'yyyy-MM-dd')}` : '';
    useEffect(() => {
        if (!quoteKey) return;   // nothing to quote; quoteReady and payTotal ignore an old quote
        const [type, ci, co] = quoteKey.split('|');
        let gone = false;
        fetch(`/api/quote?type=${type}&in=${ci}&out=${co}${staying ? '&ext=1' : ''}`)
            .then(r => (r.ok ? r.json() : null))
            .then(q => { if (!gone) { setQuote(q && typeof q.total === 'number' ? q : q && q.available === false ? { available: false, total: 0, message: q.message } : null); setQuoteFor(quoteKey); } })
            .catch(() => { if (!gone) { setQuote(null); setQuoteFor(quoteKey); } });
        return () => { gone = true; };
    }, [quoteKey, staying]);
    const quoteReady = !quoteKey || quoteFor === quoteKey;
    const choiceKey = `${selectedRoom?.id}|${selectedOptionKey}|${selectedDuplex}|${checkIn?.getTime()}|${checkOut?.getTime()}`;

    // what the guest pays: the server's quote for a room type, else the page's own sum for flats
    const liveQuote = quoteKey && quoteReady ? quote : null;
    const payTotal = newPrice?.key === choiceKey ? newPrice.total : (selectedDuplex ? duplexTotal
        // one room of a flat is priced like any single room: the long-stay discount applies (bundles are fixed)
        : isApartment ? (selectedOption ? (selectedOption.type === 'single' ? applyDiscount(selectedOption.price, nights, discountRules) : selectedOption.price) : 0)
            : liveQuote && liveQuote.available && liveQuote.total > 0 ? liveQuote.total : totalAmount);
    const quoteBlocks = !!quoteKey && quoteReady && liveQuote?.available === false;
    const emailFix = guestEmail ? emailSuggestion(guestEmail) : null;
    const phoneOk = !!phoneDigits(guestPhone);
    // the confirmation (address, caretaker, times) goes to the guest's email, so it is required (owner, 18 Dec 2026)
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(guestEmail.trim());
    const canPay = canBook && canEnquire && quoteReady && !quoteBlocks && guestName.trim().length >= 2 && phoneOk && emailOk && !isBooking;

    const handleBooking = async () => {
        // Duplex bundles let the API pick the concrete free unit (no roomId).
        const bookingRoomId = selectedDuplex ? undefined : (isApartment ? selectedOption?.roomIds[0] : selectedRoom?.id);
        const bookingModeToSend = selectedDuplex ? selectedDuplex : (isApartment ? bookingMode : 'single');
        if ((!bookingRoomId && !selectedDuplex) || !checkIn || !checkOut || guestName.trim().length < 2) {
            setError('Please enter your name and pick your dates');
            return;
        }
        if (!phoneDigits(guestPhone)) {
            setError('Enter your WhatsApp number, so we can send you the address');
            return;
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(guestEmail.trim())) {
            setError('Enter your email. We send your booking confirmation there');
            return;
        }
        if (property.minimum_stay && nights < property.minimum_stay) {
            setError(`Minimum stay is ${property.minimum_stay} nights`);
            return;
        }
        setIsBooking(true);
        setError('');
        try {
            const response = await fetch('/api/bookings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...(bookingRoomId ? { roomId: bookingRoomId } : {}),
                    propertyId: property.id,
                    mode: bookingModeToSend,
                    guestName,
                    guestEmail: guestEmail.trim() || null,
                    guestPhone,
                    checkIn: format(checkIn, 'yyyy-MM-dd'),
                    checkOut: format(checkOut, 'yyyy-MM-dd'),
                    marketingConsent,
                    expectedTotal: payTotal,
                    linkCode: new URLSearchParams(window.location.search).get('link') || null,   // the staff booking link, if one brought them here
                }),
            });
            const data = await response.json();
            // the price changed (a special-date price, a discount): show it and let the guest tap Pay again
            if (response.status === 409 && data.priceChanged && typeof data.total === 'number') {
                setNewPrice({ key: choiceKey, total: data.total });
                throw new Error(data.error);
            }
            if (!response.ok) throw new Error(data.error || 'Failed to initialize payment');
            if (data.paystackUrl) {
                window.location.href = data.paystackUrl;
            } else {
                throw new Error('No payment URL returned');
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Something went wrong');
        } finally {
            setIsBooking(false);
        }
    };

    const handleWhatsAppEnquiry = () => {
        if (!checkIn || !checkOut) return;
        const whatsappNumber = (contactWhatsapp || '2349067779344').replace(/\D/g, '');
        const propertyUrl = `${typeof window !== 'undefined' ? window.location.origin : 'https://9jarooms.com'}/property/${property.id}`;
        const enquiryTotal = selectedDuplex ? duplexTotal : (isApartment && selectedOption ? selectedOption.price : totalAmount);
        const optionLine = selectedDuplex
            ? [`🏠 Option: ${duplexLabel}`]
            : (isApartment && selectedOption ? [`🏠 Option: ${selectedOption.label}`] : []);
        const message = [
            `Hi, I'd like to book *${property.name}*`,
            ...optionLine,
            ``,
            `📅 Check-in: ${format(checkIn, 'EEE, MMM d yyyy')}`,
            `📅 Check-out: ${format(checkOut, 'EEE, MMM d yyyy')}`,
            `🌙 ${nights} night${nights !== 1 ? 's' : ''}`,
            `💰 Total: ₦${enquiryTotal.toLocaleString()}`,
            ``,
            `🔗 ${propertyUrl}`,
            ``,
            `Is it available?`,
        ].join('\n');

        // Meta Pixel — fire when user taps WhatsApp enquiry button
        // Paste your pixel snippet in /app/layout.tsx, then this event auto-tracks
        if (typeof window !== 'undefined' && (window as any).fbq) {
            (window as any).fbq('track', 'InitiateCheckout', {
                content_name: property.name,
                content_type: 'shortlet',
                value: enquiryTotal,
                currency: 'NGN',
                num_nights: nights,
            });
        }

        trackEvent('whatsapp_click');
        window.open(`https://wa.me/${whatsappNumber}?text=${encodeURIComponent(message)}`, '_blank');
    };

    const trackPixelContact = (method: 'call' | 'whatsapp') => {
        if (typeof window !== 'undefined' && (window as any).fbq) {
            (window as any).fbq('track', 'Contact', {
                content_name: property.name,
                contact_method: method,
            });
        }
        trackEvent(method === 'call' ? 'call_click' : 'whatsapp_click');
    };

    // Has any discount rules to show
    const hasDiscounts = discountRules && discountRules.length > 0;

    const waNumber = contactWhatsapp?.replace(/\D/g, '') || '';
    const waMessage = encodeURIComponent(`Hi, I'd like to book ${property.name}. Please confirm availability and price.`);

    return (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 pb-28 lg:pb-8">
            {/* Discovery Banner */}
            <a
                href="/rooms"
                className="flex items-center justify-between gap-3 mb-6 px-4 py-3 bg-green-50 border border-green-200 rounded-xl hover:bg-green-100 transition-colors group"
            >
                <div className="flex items-center gap-2.5 min-w-0">
                    <MapPin size={16} className="text-green-600 shrink-0" />
                    <span className="text-sm font-medium text-green-800 truncate">
                        Exploring {property.city}? Browse all available properties
                    </span>
                </div>
                <ChevronRight size={16} className="text-green-600 shrink-0 group-hover:translate-x-0.5 transition-transform" />
            </a>

            {/* Breadcrumb */}
            <nav className="flex items-center gap-2 text-sm text-gray-500 mb-6">
                <a href="/rooms" className="hover:text-gray-900 transition-colors">Properties</a>
                <ChevronRight size={14} />
                <span className="text-gray-900 font-medium">{property.name}</span>
            </nav>

            {/* Book Directly Banner */}
            {(contactPhone || contactWhatsapp) && (
                <div className="mb-8 rounded-2xl bg-gradient-to-br from-green-600 to-green-700 p-5 sm:p-6 text-white shadow-md">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                        <div>
                            <p className="text-xs font-semibold uppercase tracking-widest text-green-200 mb-1">Book Directly</p>
                            <h2 className="text-lg font-bold leading-snug">Prefer to speak with someone first?</h2>
                            <p className="text-sm text-green-100 mt-1">Call or WhatsApp our team — we'll confirm availability and handle your booking for you.</p>
                        </div>
                        <div className="flex gap-3 shrink-0">
                            {contactPhone && (
                                <a
                                    href={`tel:${contactPhone}`}
                                    onClick={() => { trackConversion(CONVERSION_CONTACT); trackPixelContact('call'); }}
                                    className="flex items-center gap-2 px-4 py-3 bg-white/15 hover:bg-white/25 border border-white/20 rounded-xl text-sm font-semibold transition-all"
                                >
                                    <Phone size={16} />
                                    Call Now
                                </a>
                            )}
                            {contactWhatsapp && (
                                <a
                                    href={`https://wa.me/${waNumber}?text=${waMessage}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => { trackConversion(CONVERSION_CONTACT); trackPixelContact('whatsapp'); }}
                                    className="flex items-center gap-2 px-4 py-3 bg-white text-green-700 hover:bg-green-50 rounded-xl text-sm font-semibold transition-all shadow-sm"
                                >
                                    <MessageCircle size={16} />
                                    WhatsApp Us
                                </a>
                            )}
                        </div>
                    </div>
                </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                {/* Left Column - Property Details */}
                <div className="lg:col-span-2 space-y-8">
                    {/* Hero Image / Gallery */}
                    <div className="rounded-2xl overflow-hidden shadow-sm">
                        <PropertyGallery
                            key={selectedRoom?.id || 'main'}
                            thumbnail={!selectedRoom ? (property.thumbnail ?? undefined) : undefined}
                            images={selectedRoom?.images?.length ? selectedRoom.images : property.images}
                        />
                    </div>

                    {/* Title & Location */}
                    <div className="flex flex-col items-center text-center pb-4 border-b border-gray-100">
                        <h1 className="text-3xl md:text-4xl font-serif font-bold text-gray-900">{property.name}</h1>
                        <div className="flex items-center justify-center gap-2 mt-3 text-gray-500">
                            <MapPin size={16} />
                            <span>{property.area}, {property.city}</span>
                        </div>
                        <div className="mt-5">
                            <button
                                onClick={async () => {
                                    try {
                                        await navigator.clipboard.writeText(window.location.href);
                                        setCopied(true);
                                        setTimeout(() => setCopied(false), 2000);
                                    } catch (err) {
                                        console.error('Failed to copy', err);
                                    }
                                }}
                                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-white hover:bg-gray-50 text-gray-700 rounded-full transition-colors border border-gray-200 shadow-sm"
                            >
                                {copied ? <CheckCircle size={16} strokeWidth={2} className="text-green-500" /> : <Copy size={16} strokeWidth={2} />}
                                <span className="font-medium text-sm">{copied ? 'Link Copied!' : 'Copy Link to Page'}</span>
                            </button>
                        </div>
                    </div>

                    {/* Key Info */}
                    <div className="flex flex-wrap items-center gap-4 sm:gap-6 py-4 border-y border-gray-100">
                        <div className="flex items-center gap-2 text-sm">
                            <Users size={18} className="text-green-500" />
                            <span>{property.max_guests} guests max</span>
                        </div>
                        <div className="flex items-center gap-2 text-sm">
                            <Clock size={18} className="text-green-500" />
                            <span>Check-in: {property.check_in_time}</span>
                        </div>
                        <div className="flex items-center gap-2 text-sm">
                            <Clock size={18} className="text-green-500" />
                            <span>Check-out: {property.check_out_time}</span>
                        </div>
                        {property.minimum_stay && property.minimum_stay > 1 && (
                            <div className="flex items-center gap-2 text-sm">
                                <CalendarDays size={18} className="text-green-500" />
                                <span>{property.minimum_stay} nights minimum</span>
                            </div>
                        )}
                    </div>

                    {/* Discount badges */}
                    {hasDiscounts && (
                        <div className="flex flex-wrap gap-2">
                            {discountRules!.sort((a, b) => a.min_nights - b.min_nights).map((rule, i) => (
                                <div key={i} className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 border border-amber-200 rounded-full text-xs font-medium text-amber-800">
                                    <Tag size={12} />
                                    Stay {rule.min_nights}+ nights → {formatDiscountText(rule)}
                                </div>
                            ))}
                        </div>
                    )}

                    {/* Description */}
                    {property.description && (
                        <div className="text-center md:text-left">
                            <h2 className="text-xl font-serif font-semibold text-gray-900 mb-4">About this place</h2>
                            <p className="text-gray-600 leading-relaxed text-lg font-light">{property.description}</p>
                        </div>
                    )}

                    {/* Amenities */}
                    {property.amenities && property.amenities.length > 0 && (
                        <div>
                            <h2 className="text-lg font-semibold text-gray-900 mb-3">Amenities</h2>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                {property.amenities.map((amenity) => (
                                    <div
                                        key={amenity}
                                        className="flex items-center gap-3 p-3 rounded-xl bg-gray-50 text-sm"
                                    >
                                        <span className="text-green-500">
                                            {amenityIconMap[amenity] || <Check size={18} />}
                                        </span>
                                        {amenity}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* House Rules */}
                    {property.house_rules && (
                        <div className="text-center md:text-left">
                            <h2 className="text-xl font-serif font-semibold text-gray-900 mb-4">House Rules</h2>
                            <p className="text-gray-600 leading-relaxed font-light">{property.house_rules}</p>
                        </div>
                    )}
                </div>

                {/* Right Column - Booking Widget */}
                <div className="lg:col-span-1">
                    <div className="sticky top-24 space-y-6">
                        {/* Price Card */}
                        <div className="bg-white rounded-2xl border border-gray-100 p-6 shadow-sm">
                            <div className="flex items-baseline gap-1 mb-2">
                                {property.type === 'Shared Apartment' && !selectedRoom && rooms.length > 0 ? (
                                    (() => {
                                        const prices = rooms.map(r => r.price_per_night ?? 0);
                                        const min = Math.min(...prices);
                                        const max = Math.max(...prices);
                                        return (
                                            <span className="text-2xl font-bold text-gray-900">
                                                ₦{formatPrice(min)} - ₦{formatPrice(max)}
                                            </span>
                                        );
                                    })()
                                ) : (
                                    <span className="text-2xl font-bold text-gray-900">₦{formatPrice(pricePerNight)}</span>
                                )}
                                <span className="text-gray-400">/ night</span>
                            </div>

                            {/* Minimum stay badge */}
                            {property.minimum_stay && property.minimum_stay > 1 && (
                                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-blue-50 text-blue-700 rounded-full text-xs font-medium mb-4">
                                    <CalendarDays size={12} />
                                    Minimum {property.minimum_stay} nights
                                </div>
                            )}

                            {/* Room Selection (if multiple rooms) — non-apartment only */}
                            {!isApartment && rooms.length > 1 && (
                                <div className="mb-6">
                                    <label className="text-sm font-medium text-gray-700 mb-2 block">Select Room</label>
                                    <div className="space-y-2">
                                        {rooms.map((room) => (
                                            <button
                                                key={room.id}
                                                onClick={() => {
                                                    setSelectedRoom(room);
                                                    setSelectedDuplex(null);
                                                    setCheckIn(null);
                                                    setCheckOut(null);
                                                }}
                                                className={`w-full text-left p-3 rounded-xl border transition-all ${selectedRoom?.id === room.id && !selectedDuplex
                                                    ? 'border-green-400 bg-green-50'
                                                    : 'border-gray-100 hover:border-gray-200'
                                                    }`}
                                            >
                                                <div className="flex items-center justify-between">
                                                    <div>
                                                        <p className="font-medium text-sm">{room.name}</p>
                                                        {room.description && (
                                                            <p className="text-xs text-gray-500 mt-0.5">{room.description}</p>
                                                        )}
                                                    </div>
                                                    <span className="text-sm font-semibold">
                                                        ₦{formatPrice(room.price_per_night || property.price_per_night)}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-1 mt-1 text-xs text-gray-400">
                                                    <Users size={12} />
                                                    {room.max_guests} guests
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Duplex bundle options (Kaura: whole 3-bed / 2-bed unit) */}
                            {!isApartment && hasDuplex && (
                                <div className="mb-6">
                                    <label className="text-sm font-medium text-gray-700 mb-2 block">Or book a whole duplex</label>
                                    <div className="space-y-2">
                                        {(['whole', 'two_bed'] as const).map((m) => {
                                            const price = m === 'whole' ? duplexData!.threeBedPrice : duplexData!.twoBedPrice;
                                            if (price == null) return null;
                                            const label = m === 'whole' ? wholeLabel : '2-Bed Duplex';
                                            const sub = m === 'whole' ? 'Entire unit — 3 bedrooms' : '2 bedrooms — third room kept private';
                                            const isSel = selectedDuplex === m;
                                            return (
                                                <button
                                                    key={m}
                                                    type="button"
                                                    onClick={() => {
                                                        setSelectedDuplex(m);
                                                        setSelectedRoom(null);
                                                        setCheckIn(null);
                                                        setCheckOut(null);
                                                    }}
                                                    className={`w-full text-left p-3 rounded-xl border transition-all ${isSel
                                                        ? 'border-green-400 bg-green-50'
                                                        : 'border-gray-100 hover:border-gray-200'
                                                        }`}
                                                >
                                                    <div className="flex items-center justify-between">
                                                        <div>
                                                            <p className="font-medium text-sm">{label}</p>
                                                            <p className="text-xs text-gray-500 mt-0.5">{sub}</p>
                                                        </div>
                                                        <span className="text-sm font-semibold shrink-0">
                                                            ₦{formatPrice(price)}<span className="font-normal text-gray-400">/night</span>
                                                        </span>
                                                    </div>
                                                </button>
                                            );
                                        })}
                                    </div>
                                    {selectedDuplex && checkIn && checkOut && nights > 0 && !duplexAvailable && (
                                        <p className="text-xs text-amber-600 mt-2">No whole duplex is free for these dates. Please try different dates.</p>
                                    )}
                                </div>
                            )}

                            {/* Calendar */}
                            {isApartment ? (
                                <>
                                    <p className="text-sm text-gray-500 mb-3">Book a single room, or take the whole apartment.</p>
                                    <BookingCalendar
                                        fromTomorrow={!staying}
                                        maxDaysAhead={CALENDAR_DAYS}
                                        availability={apartmentCalendarAvailability}
                                        onDateSelect={handleDateSelect}
                                        selectedCheckIn={checkIn}
                                        selectedCheckOut={checkOut}
                                        minimumStay={property.minimum_stay || 1}
                                    />

                                    {checkIn && checkOut && nights > 0 && (
                                        <div className="mt-6">
                                            <label className="text-sm font-medium text-gray-700 mb-2 block">Choose your option</label>
                                            <div className="space-y-2">
                                                {apartmentOptions.map((opt) => {
                                                    const roomForOpt = opt.type === 'single'
                                                        ? rooms.find((r) => r.id === opt.roomIds[0])
                                                        : null;
                                                    const balcony = roomForOpt
                                                        ? roomTypeLabel[(roomForOpt as unknown as { room_type: string | null }).room_type ?? '']
                                                        : null;
                                                    const isSelected = selectedOptionKey === opt.key;
                                                    return (
                                                        <button
                                                            key={opt.key}
                                                            type="button"
                                                            disabled={!opt.available}
                                                            onClick={() => {
                                                                setSelectedOptionKey(opt.key);
                                                                setBookingMode(opt.type);
                                                            }}
                                                            className={`w-full text-left p-3 rounded-xl border transition-all ${!opt.available
                                                                ? 'border-gray-100 bg-gray-50 opacity-60 cursor-not-allowed'
                                                                : isSelected
                                                                    ? 'border-green-400 bg-green-50'
                                                                    : 'border-gray-100 hover:border-gray-200'
                                                                }`}
                                                        >
                                                            <div className="flex items-center justify-between">
                                                                <div>
                                                                    <p className="font-medium text-sm">{opt.label}</p>
                                                                    {balcony && (
                                                                        <p className="text-xs text-gray-500 mt-0.5">{balcony}</p>
                                                                    )}
                                                                    {!opt.available && (
                                                                        <p className="text-xs text-gray-400 mt-0.5">Not available for these dates</p>
                                                                    )}
                                                                </div>
                                                                <span className="text-sm font-semibold shrink-0">
                                                                    ₦{formatPrice(opt.pricePerNight)}<span className="font-normal text-gray-400">/night</span>
                                                                </span>
                                                            </div>
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                </>
                            ) : selectedDuplex ? (
                                <BookingCalendar
                                    fromTomorrow={!staying}
                                    maxDaysAhead={CALENDAR_DAYS}
                                    availability={duplexCalendarAvailability}
                                    onDateSelect={handleDateSelect}
                                    selectedCheckIn={checkIn}
                                    selectedCheckOut={checkOut}
                                    minimumStay={property.minimum_stay || 1}
                                />
                            ) : selectedRoom ? (
                                <BookingCalendar
                                    fromTomorrow={!staying}
                                    maxDaysAhead={CALENDAR_DAYS}
                                    availability={roomAvailability}
                                    rooms={typeRoomNights[selectedRoom.id]}
                                    onDateSelect={handleDateSelect}
                                    selectedCheckIn={checkIn}
                                    selectedCheckOut={checkOut}
                                    minimumStay={property.minimum_stay || 1}
                                />
                            ) : (
                                <div className="text-center py-8 text-gray-400 text-sm">
                                    Select a room or duplex to view availability
                                </div>
                            )}

                            {/* no same-day bookings online (owner, 22 Dec 2026): today goes to WhatsApp */}
                            {!staying && (
                                <p className="mt-3 rounded-xl bg-gray-50 px-3 py-2.5 text-[13px] leading-snug text-gray-600">
                                    Online booking starts from tomorrow. Need a room today?{' '}
                                    {waNumber
                                        ? <a href={`https://wa.me/${waNumber}?text=${encodeURIComponent('Hi 9jaRooms, I need a room for today. Which rooms are free?')}`} target="_blank" rel="noopener noreferrer" className="font-semibold text-green-700 underline">Message us on WhatsApp</a>
                                        : 'Message us on WhatsApp.'}
                                </p>
                            )}

                            {/* Discount Nudge */}
                            {nextDiscount && nights > 0 && !appliedDiscount && (
                                <div className="mt-4 p-3 bg-amber-50 border border-amber-100 rounded-xl text-sm flex items-start gap-2">
                                    <Sparkles size={16} className="text-amber-500 shrink-0 mt-0.5" />
                                    <div>
                                        <p className="font-medium text-amber-800">
                                            Stay {nextDiscount.min_nights} nights to get {formatDiscountText(nextDiscount)}!
                                        </p>
                                        <p className="text-xs text-amber-600 mt-0.5">
                                            Just {nextDiscount.min_nights - nights} more {nextDiscount.min_nights - nights === 1 ? 'night' : 'nights'} to unlock this deal
                                        </p>
                                    </div>
                                </div>
                            )}

                            {/* Also nudge when they have a discount but there's a better one  */}
                            {appliedDiscount && nextDiscount && (
                                <div className="mt-3 p-2.5 bg-green-50 border border-green-100 rounded-xl text-xs flex items-start gap-2">
                                    <Sparkles size={14} className="text-green-500 shrink-0 mt-0.5" />
                                    <span className="text-green-700">
                                        Stay {nextDiscount.min_nights} nights + to get {formatDiscountText(nextDiscount)} — just {nextDiscount.min_nights - nights} more {nextDiscount.min_nights - nights === 1 ? 'night' : 'nights'}!
                                    </span>
                                </div>
                            )}

                            {/* Pricing Summary — apartment (selected option) */}
                            {isApartment && checkIn && checkOut && nights > 0 && selectedOption && (
                                <div className="mt-6 pt-4 border-t border-gray-100 space-y-2">
                                    <div className="flex justify-between text-sm">
                                        <span className="text-gray-500">{selectedOption.label} · ₦{formatPrice(selectedOption.pricePerNight)} × {nights} nights</span>
                                        <span className="text-gray-900">₦{formatPrice(selectedOption.price)}</span>
                                    </div>
                                    <div className="flex justify-between font-semibold text-lg pt-2 border-t border-gray-100">
                                        <span>Total</span>
                                        <span className="text-green-600">₦{formatPrice(payTotal)}</span>
                                    </div>
                                </div>
                            )}

                            {/* Pricing Summary — duplex bundle */}
                            {selectedDuplex && checkIn && checkOut && nights > 0 && duplexAvailable && (
                                <div className="mt-6 pt-4 border-t border-gray-100 space-y-2">
                                    <div className="flex justify-between text-sm">
                                        <span className="text-gray-500">{duplexLabel} · ₦{formatPrice(duplexUnitPrice)} × {nights} nights</span>
                                        <span className="text-gray-900">₦{formatPrice(duplexTotal)}</span>
                                    </div>
                                    <div className="flex justify-between font-semibold text-lg pt-2 border-t border-gray-100">
                                        <span>Total</span>
                                        <span className="text-green-600">₦{formatPrice(duplexTotal)}</span>
                                    </div>
                                </div>
                            )}

                            {/* Pricing Summary — single room / non-apartment */}
                            {!isApartment && !selectedDuplex && checkIn && checkOut && nights > 0 && (
                                <div className="mt-6 pt-4 border-t border-gray-100 space-y-2">
                                    <div className="flex justify-between text-sm">
                                        <span className="text-gray-500">₦{formatPrice(pricePerNight)} × {nights} nights</span>
                                        <span className="text-gray-900">₦{formatPrice(subtotal)}</span>
                                    </div>
                                    {appliedDiscount && discountAmount > 0 && (
                                        <div className="flex justify-between text-sm">
                                            <span className="text-green-600 flex items-center gap-1">
                                                <Tag size={12} />
                                                {formatDiscountText(appliedDiscount)} ({appliedDiscount.min_nights}+ nights)
                                            </span>
                                            <span className="text-green-600">-₦{formatPrice(discountAmount)}</span>
                                        </div>
                                    )}
                                    {payTotal !== totalAmount && (
                                        <p className="text-[12.5px] text-gray-500">Some of these nights have a special price: the total below is the exact amount for your dates.</p>
                                    )}
                                    <div className="flex justify-between font-semibold text-lg pt-2 border-t border-gray-100">
                                        <span>Total</span>
                                        <div className="text-right">
                                            {appliedDiscount && discountAmount > 0 && payTotal === totalAmount && (
                                                <span className="text-sm line-through text-gray-400 mr-2">₦{formatPrice(subtotal)}</span>
                                            )}
                                            <span className="text-green-600">₦{formatPrice(payTotal)}</span>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Book and pay online (audit 9 Dec, B3-04): name, WhatsApp, optional email, offers box never ticked */}
                            {canBook && canEnquire && (
                                <div className="mt-6 rounded-2xl border border-gray-200 p-4 space-y-3">
                                    {!onlineOpen && (
                                        <p className="rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] font-medium text-amber-900">Admin test: guests do not see this form until online booking is switched on in Settings.</p>
                                    )}
                                    {quoteKey && !quoteReady && <p className="text-[13px] text-gray-500">Checking these dates…</p>}
                                    {quoteBlocks && (
                                        <p className="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{liveQuote?.message || 'Not available for these dates.'} Try other dates, or message us on WhatsApp.
                                            {checkIn && checkOut && <a href={`/rooms?in=${format(checkIn, 'yyyy-MM-dd')}&out=${format(checkOut, 'yyyy-MM-dd')}`} className="mt-1 block font-semibold underline">See other rooms free on these dates</a>}</p>
                                    )}
                                    {!quoteBlocks && (
                                        <>
                                            <p className="text-[15px] font-semibold text-gray-900">Book and pay now</p>
                                            <label className="block">
                                                <span className="text-[13px] font-medium text-gray-700">Full name</span>
                                                <input value={guestName} onChange={e => setGuestName(e.target.value)} autoComplete="name"
                                                    className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-[15px] outline-none focus:border-green-500" />
                                            </label>
                                            <label className="block">
                                                <span className="text-[13px] font-medium text-gray-700">WhatsApp number</span>
                                                <input value={guestPhone} onChange={e => setGuestPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0803 123 4567"
                                                    className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-[15px] outline-none focus:border-green-500" />
                                                {guestPhone && !phoneOk && <span className="mt-1 block text-[12.5px] text-red-600">Enter the full number, at least 10 digits.</span>}
                                            </label>
                                            <label className="block">
                                                <span className="text-[13px] font-medium text-gray-700">Email <span className="font-normal text-gray-400">(we send your booking confirmation here)</span></span>
                                                <input value={guestEmail} onChange={e => setGuestEmail(e.target.value)} type="email" inputMode="email" autoComplete="email" required
                                                    className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-[15px] outline-none focus:border-green-500" />
                                                {guestEmail && !emailOk && <span className="mt-1 block text-[12.5px] text-red-600">Enter a full email address, like name@gmail.com.</span>}
                                                {emailFix && (
                                                    <button type="button" onClick={() => setGuestEmail(emailFix)} className="mt-1 text-left text-[12.5px] text-amber-700 underline">Did you mean {emailFix}?</button>
                                                )}
                                            </label>
                                            {phoneOk && (
                                                <p className="rounded-lg bg-gray-50 px-3 py-2 text-[12.5px] text-gray-600">
                                                    We will send the address to WhatsApp <b>{guestPhone.trim()}</b>{guestEmail.trim() ? <> and to <b>{guestEmail.trim()}</b></> : null}. Please check {guestEmail.trim() ? 'they are' : 'it is'} right.
                                                </p>
                                            )}
                                            <label className="flex items-start gap-2.5 text-[13px] text-gray-700">
                                                <input type="checkbox" checked={marketingConsent} onChange={e => setMarketingConsent(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-green-600" />
                                                <span>Send me offers and new rooms on WhatsApp or email. You can stop any time.</span>
                                            </label>
                                            <p className="flex items-start gap-2 text-[12.5px] leading-snug text-gray-600">
                                                <ShieldCheck size={16} className="mt-px shrink-0 text-green-600" />
                                                <span>Not happy with the room when you arrive? Tell us within 1 hour and we move you or refund you in full. By paying you agree to our <a href="/terms" target="_blank" className="underline">booking terms</a>.</span>
                                            </p>
                                            {payTotal > 0 && (
                                                <div className="rounded-lg bg-gray-50 px-3 py-2 text-[13px] text-gray-700 space-y-0.5">
                                                    <p className="flex justify-between"><span>Room</span><span>₦{formatPrice(payTotal)}</span></p>
                                                    <p className="flex justify-between"><span>Payment fee (Paystack)</span><span>₦{formatPrice(paystackFee(payTotal))}</span></p>
                                                    <p className="flex justify-between font-semibold text-gray-900"><span>You pay</span><span>₦{formatPrice(withFee(payTotal))}</span></p>
                                                </div>
                                            )}
                                            {error && <p className="text-[13px] text-red-600">{error}</p>}
                                            <button type="button" onClick={handleBooking} disabled={!canPay}
                                                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-green-700 text-[15.5px] font-semibold text-white hover:bg-green-800 disabled:bg-gray-200 disabled:text-gray-500">
                                                <Lock size={16} /> {isBooking ? 'Opening payment…' : `Pay ₦${formatPrice(withFee(payTotal))} securely`}
                                            </button>
                                            <p className="text-center text-[11.5px] text-gray-400">Paid through Paystack. Your room is held for 10 minutes while you pay.</p>
                                        </>
                                    )}
                                </div>
                            )}

                            {/* WhatsApp Enquiry Button */}
                            {canEnquire ? (
                                <button
                                    onClick={handleWhatsAppEnquiry}
                                    className="w-full mt-6 bg-[#25D366] hover:bg-[#1ebe5d] text-white py-3.5 rounded-xl font-semibold transition-colors flex items-center justify-center gap-2 shadow-sm"
                                >
                                    <MessageCircle size={18} />
                                    Enquire on WhatsApp
                                </button>
                            ) : (
                                <button
                                    disabled
                                    className="w-full mt-6 bg-gray-100 text-gray-400 py-3.5 rounded-xl font-semibold cursor-not-allowed"
                                >
                                    {selectedDuplex && checkIn && checkOut && !duplexAvailable
                                        ? 'Not available for these dates'
                                        : isApartment && checkIn && checkOut ? 'Choose an option to enquire'
                                            : 'Select dates to enquire'}
                                </button>
                            )}
                            {checkIn && checkOut && !canBook && (
                                <p className="text-center text-xs text-gray-400 mt-2">Our team will confirm availability and send your payment link</p>
                            )}

                            {/* Direct Pay Coming Soon */}
                            {checkIn && checkOut && !canBook && (
                                <div className="mt-4 pt-4 border-t border-gray-100">
                                    <div className="w-full py-3 rounded-xl border border-dashed border-gray-200 text-center">
                                        <p className="text-xs font-medium text-gray-400">Direct payment <span className="text-gray-500">coming soon</span></p>
                                        <p className="text-[11px] text-gray-400 mt-0.5">For now, our team will handle your booking via WhatsApp</p>
                                    </div>
                                </div>
                            )}
                        </div>

                    </div>
                </div>
            </div>

            {/* Sticky mobile bottom bar */}
            {(contactPhone || contactWhatsapp) && (
                <div className="fixed bottom-0 left-0 right-0 z-50 lg:hidden bg-white border-t border-gray-100 px-4 py-3 flex gap-3 shadow-lg">
                    {contactPhone && (
                        <a
                            href={`tel:${contactPhone}`}
                            onClick={() => { trackConversion(CONVERSION_CONTACT); trackPixelContact('call'); }}
                            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl border border-gray-200 text-sm font-semibold text-gray-800 hover:bg-gray-50 transition-colors"
                        >
                            <Phone size={16} className="text-green-600" />
                            Call Now
                        </a>
                    )}
                    {contactWhatsapp && (
                        <a
                            href={`https://wa.me/${waNumber}?text=${waMessage}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => { trackConversion(CONVERSION_CONTACT); trackPixelContact('whatsapp'); }}
                            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-green-500 hover:bg-green-600 text-white text-sm font-semibold transition-colors"
                        >
                            <MessageCircle size={16} />
                            WhatsApp Us
                        </a>
                    )}
                </div>
            )}

            {/* Similar Properties */}
            {similarProperties.length > 0 && (
                <div className="mt-16 pt-10 border-t border-gray-100">
                    <div className="flex items-center justify-between mb-6">
                        <div>
                            <h2 className="text-xl font-serif font-semibold text-gray-900">
                                More stays in {property.area}
                            </h2>
                            <p className="text-sm text-gray-400 mt-1">You might also like these</p>
                        </div>
                        <a
                            href="/rooms"
                            className="hidden sm:flex items-center gap-1.5 text-sm font-medium text-green-600 hover:text-green-700 transition-colors"
                        >
                            View all <ChevronRight size={16} />
                        </a>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
                        {similarProperties.map((p) => (
                            <PropertyCard key={p.id} property={p} />
                        ))}
                    </div>

                    <a
                        href="/rooms"
                        className="mt-8 flex items-center justify-center gap-2 w-full py-3.5 bg-green-500 hover:bg-green-600 text-white font-semibold rounded-xl transition-colors"
                    >
                        View all properties in {property.city}
                        <ChevronRight size={18} />
                    </a>
                </div>
            )}
        </div>
    );
}
