import 'server-only';
// Paystack API helpers for 9jaRooms

const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY!;
const PAYSTACK_BASE_URL = 'https://api.paystack.co';

interface InitializePaymentParams {
    email: string;
    amount: number; // In kobo (NGN * 100)
    reference: string;
    subaccount?: string | null; // Owner's Paystack sub-account code; omitted = main account
    metadata?: Record<string, unknown>;
    callbackUrl?: string;
}

interface PaystackInitResponse {
    status: boolean;
    message: string;
    data: {
        authorization_url: string;
        access_code: string;
        reference: string;
    };
}

interface PaystackVerifyResponse {
    status: boolean;
    message: string;
    data: {
        status: string;
        reference: string;
        amount: number;
        currency: string;
        metadata: Record<string, unknown>;
    };
}

// Simulated Paystack for local demos and testing: no network, the "payment
// page" is /booking/mock-pay and verification always succeeds. Never active
// in production, whatever the env var says.
export const PAYSTACK_MOCK = process.env.PAYSTACK_MOCK === '1' && process.env.NODE_ENV !== 'production';

// Initialize a payment transaction
export async function initializePayment(
    params: InitializePaymentParams
): Promise<PaystackInitResponse> {
    if (PAYSTACK_MOCK) {
        const base = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/$/, '');
        const q = new URLSearchParams({ ref: params.reference, amount: String(params.amount), email: params.email });
        return {
            status: true,
            message: 'mock',
            data: { authorization_url: `${base}/booking/mock-pay?${q}`, access_code: 'mock', reference: params.reference },
        };
    }
    const body: Record<string, unknown> = {
        email: params.email,
        amount: params.amount,
        reference: params.reference,
        // 9jaRooms manages every property itself: no owner split, all money settles to the main account.
        // (params.subaccount is accepted for old callers and ignored on purpose.)
        callback_url: params.callbackUrl || `${process.env.NEXT_PUBLIC_APP_URL}/booking/confirm`,
        metadata: {
            ...params.metadata,
            custom_fields: [],
        },
    };

    const response = await fetch(`${PAYSTACK_BASE_URL}/transaction/initialize`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${PAYSTACK_SECRET}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    });

    if (!response.ok) {
        const error = await response.text();
        console.error('Paystack API Error:', response.status, error);
        throw new Error(`Paystack initialization failed: ${error}`);
    }

    return response.json();
}

// Verify a payment transaction
export async function verifyPayment(reference: string): Promise<PaystackVerifyResponse> {
    if (PAYSTACK_MOCK) {
        return { status: true, message: 'mock', data: { status: 'success', reference, amount: 0, currency: 'NGN', metadata: {} } };
    }
    const response = await fetch(
        `${PAYSTACK_BASE_URL}/transaction/verify/${reference}`,
        {
            headers: {
                Authorization: `Bearer ${PAYSTACK_SECRET}`,
            },
        }
    );

    if (!response.ok) {
        const error = await response.text();
        throw new Error(`Paystack verification failed: ${error}`);
    }

    return response.json();
}

// Validate Paystack webhook signature
export function validateWebhookSignature(
    body: string,
    signature: string
): boolean {
    const crypto = require('crypto');
    const hash = crypto
        .createHmac('sha512', PAYSTACK_SECRET)
        .update(body)
        .digest('hex');

    const a = Buffer.from(hash), b = Buffer.from(String(signature || ''));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// A booking reference guests can read out and type: 9JR-K7M4Q-2XWBC (owner, 18 Dec 2026: the old
// 29-character one was too long). 10 random characters from 31 that cannot be confused (no 0/O, 1/I/L)
// = 31^10 ≈ 8 x 10^14: still cannot be guessed (it opens the guest's confirmation, and lookups are
// rate-limited). Older bookings keep their long references, which still work everywhere.
const REF_LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export function generateReference(): string {
    const out = Array.from({ length: 10 }, () => REF_LETTERS[require('crypto').randomInt(31)]).join('');
    return `9JR-${out.slice(0, 5)}-${out.slice(5)}`;
}
