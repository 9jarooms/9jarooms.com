import { createAdminClient } from '@/lib/supabase/server';
import CalendarClient from './CalendarClient';
import { operatedProperties } from '@/lib/booking/occupancy';

export const dynamic = 'force-dynamic';

export default async function CrmCalendarPage({ searchParams }: {
    searchParams: Promise<{ propertyId?: string }>;
}) {
    const { propertyId } = await searchParams;
    const supabase = createAdminClient();
    // every building staff run, on the website or not (website rooms pilot: most are off the website)
    const properties = (await operatedProperties(supabase)).map(p => ({ id: p.id, name: p.name, area: p.area, price_per_night: p.price_per_night }));

    return <CalendarClient properties={properties || []} initialPropertyId={propertyId} />;
}
