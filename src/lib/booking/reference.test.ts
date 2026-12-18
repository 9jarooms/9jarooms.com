import { describe, it, expect, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { generateReference } from '@/lib/paystack';
import { cleanReference } from './extend';

describe('booking reference', () => {
    it('is short and easy to read: 9JR-XXXXX-XXXXX, no 0/O/1/I/L', () => {
        const seen = new Set<string>();
        for (let i = 0; i < 2000; i++) {
            const r = generateReference();
            expect(r).toMatch(/^9JR-[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
            seen.add(r);
        }
        expect(seen.size).toBe(2000);
    });
    it('is found however the guest types it; old long references still work', () => {
        expect(cleanReference(' 9jr-k7m4q-2xwbc ')).toBe('9JR-K7M4Q-2XWBC');
        expect(cleanReference('9JRK7M4Q2XWBC')).toBe('9JR-K7M4Q-2XWBC');
        expect(cleanReference('9jr k7m4q 2xwbc')).toBe('9JR-K7M4Q-2XWBC');
        expect(cleanReference('9JR-MXTBKSKI-2B1292B44EB3109A')).toBe('9JR-MXTBKSKI-2B1292B44EB3109A');
        expect(cleanReference('x; drop')).toBeNull();
    });
});
