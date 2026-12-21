import { redirect } from 'next/navigation';
import { createServerClient } from '@/lib/supabase/server';
import { canSeeVisits } from '@/lib/visits';
import VisitorsBoard from './VisitorsBoard';

// The owner's own screen (20 Dec 2026): anyone else who types the address goes back to Activity.
export const dynamic = 'force-dynamic';

export default async function VisitorsPage() {
    const { data: { user } } = await (await createServerClient()).auth.getUser();
    if (!canSeeVisits(user?.id)) redirect('/crm/activity');
    return <VisitorsBoard />;
}
