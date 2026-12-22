// Which buildings a member of staff works with (owner, 21 Dec 2026): admins and customer reps have
// every building; a caretaker has the buildings where properties.caretaker_id is their login.
import type { createAdminClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createAdminClient>;

// null = every building
export type Scope = string[] | null;

export async function caretakerBuildings(db: Db, userId: string): Promise<string[]> {
    const { data, error } = await db.from('properties').select('id').eq('caretaker_id', userId).eq('is_deleted', false);
    if (error) throw new Error(`Could not read the caretaker's buildings: ${error.message}`);   // never "all" by mistake
    return (data || []).map(p => p.id as string);
}

export function inScope(scope: Scope, propertyId: string | null | undefined): boolean {
    if (scope === null) return true;
    return !!propertyId && scope.includes(propertyId);
}

export const NOT_YOURS = 'That building is not one of yours. Ask a customer rep or admin.';

// Who hears about something in a building: every admin and rep, and that building's own caretaker.
export function staffForBuilding(roles: { user_id: string; role: string }[], caretakerId: string | null): string[] {
    return [...new Set(roles.filter(r => r.role === 'admin' || r.role === 'customer_rep' || (r.role === 'caretaker' && r.user_id === caretakerId)).map(r => r.user_id))];
}
