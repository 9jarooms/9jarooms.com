import { createServerClient, createAdminClient } from '@/lib/supabase/server';
import { caretakerBuildings, type Scope } from './scope';

// Guard for the CRM: admins and customer reps. The console covers every building, so caretakers are kept
// out unless the route says `caretakers: true`; such a route must keep to `propertyIds` (their own
// buildings; null = every building) in everything it reads and changes.
// Returns { user, adminClient, role, propertyIds } on success, { error, status } otherwise.
export async function requireCrm(opts: { caretakers?: boolean } = {}) {
    const sessionClient = await createServerClient();

    const { data: { user }, error: authError } = await sessionClient.auth.getUser();
    if (authError || !user) {
        return { error: 'Unauthorized: No active session', status: 401 };
    }

    const adminClient = createAdminClient();
    const { data: roleRows, error: roleError } = await adminClient
        .from('user_roles')
        .select('role')
        .eq('user_id', user.id)
        .in('role', ['admin', 'customer_rep', 'caretaker']);

    const rank = ['admin', 'customer_rep', 'caretaker'];
    const roleData = (roleRows || []).sort((a, b) => rank.indexOf(a.role) - rank.indexOf(b.role))[0];
    if (roleError || !roleData) {
        return { error: 'Forbidden: CRM access required', status: 403 };
    }

    if (roleData.role === 'caretaker' && !opts.caretakers) {
        return { error: 'This is for customer reps and admins. Ask one of them.', status: 403 };
    }

    const propertyIds: Scope = roleData.role === 'caretaker' ? await caretakerBuildings(adminClient, user.id) : null;
    return { user, adminClient, role: roleData.role as 'admin' | 'customer_rep' | 'caretaker', propertyIds };
}
