import { describe, expect, it } from 'vitest';
import { caretakerBuildings, inScope, staffForBuilding } from './scope';

describe('which buildings staff see', () => {
    it('reps and admins (null) see every building', () => {
        expect(inScope(null, 'kaura')).toBe(true);
        expect(inScope(null, null)).toBe(true);
    });
    it('a caretaker sees only their own', () => {
        expect(inScope(['kaura'], 'kaura')).toBe(true);
        expect(inScope(['kaura'], 'wuye')).toBe(false);
        expect(inScope(['kaura'], null)).toBe(false);
        expect(inScope([], 'kaura')).toBe(false);   // no building given yet: nothing, not everything
    });
    it('a failed read is an error, never "every building"', async () => {
        const q = { select: () => q, eq: () => q, then: (r: (v: unknown) => void) => r({ data: null, error: { message: 'down' } }) };
        await expect(caretakerBuildings({ from: () => q } as never, 'u')).rejects.toThrow('down');
    });
});

describe('who gets the pop-up for a building', () => {
    const roles = [
        { user_id: 'boss', role: 'admin' }, { user_id: 'umma', role: 'customer_rep' },
        { user_id: 'lucky', role: 'caretaker' }, { user_id: 'chijoke', role: 'caretaker' },
    ];
    it('admins, reps and that building\'s caretaker', () => {
        expect(staffForBuilding(roles, 'lucky')).toEqual(['boss', 'umma', 'lucky']);
    });
    it('no caretaker on the building: admins and reps only', () => {
        expect(staffForBuilding(roles, null)).toEqual(['boss', 'umma']);
    });
    it('someone who is both a rep and a caretaker hears everything, once', () => {
        expect(staffForBuilding([...roles, { user_id: 'umma', role: 'caretaker' }], 'umma')).toEqual(['boss', 'umma']);
    });
});
