import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/require-admin';
import { audit } from '@/lib/booking/crm-ops';
import { pushToAdmins } from '@/lib/push';

// Create a new owner via Supabase Admin API (staff logins are made on the console's Settings page)
export async function POST(request: NextRequest) {
    try {
        const { adminClient, user: actor, error: reqError, status } = await requireAdmin();
        if (reqError || !adminClient) return NextResponse.json({ error: reqError }, { status });
        const supabase = adminClient;
        const body = await request.json();
        // username is the primary identifier for caretakers/owners; operators use their real email
        const { username: rawUsername, email: realEmail, password, name, phone, role } = body;

        if (!password || !name || !role) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        if (role !== 'owner') {
            return NextResponse.json({ error: 'Only owner logins are made here. Staff logins are made in Settings.' }, { status: 400 });
        }
        if (typeof password !== 'string' || password.length < 12 || password.length > 72) {
            return NextResponse.json({ error: 'Password must be at least 12 characters' }, { status: 400 });
        }

        if (!rawUsername) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        const username = rawUsername || (realEmail ? realEmail.split('@')[0] : null);
        if (!username) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        // Sanitise username
        const cleanUsername = username.toLowerCase().replace(/[^a-z0-9_-]/g, '');

        // Anyone given an email signs in with it (caretakers included); otherwise the username
        // maps to an internal address.
        const authEmail = realEmail ? String(realEmail).trim().toLowerCase() : `${cleanUsername}@9jarooms.internal`;

        // 1. Check email/username isn't already taken
        const { data: existingUsers } = await supabase.auth.admin.listUsers();
        const taken = existingUsers?.users?.some(u => u.email?.toLowerCase() === authEmail.toLowerCase());
        if (taken) {
            return NextResponse.json({ error: 'Username is already taken.' }, { status: 400 });
        }

        // also check real_email metadata
        if (realEmail) {
            const realEmailTaken = existingUsers?.users?.some(
                u => u.user_metadata?.real_email?.toLowerCase() === realEmail.toLowerCase()
            );
            if (realEmailTaken) {
                return NextResponse.json({ error: 'That email address is already registered.' }, { status: 400 });
            }
        }

        // 2. Create auth user with fake internal email
        const { data: authData, error: authError } = await supabase.auth.admin.createUser({
            email: authEmail,
            password,
            email_confirm: true,
            user_metadata: { name, phone, username: cleanUsername, real_email: realEmail || null },
            app_metadata: { name },
        });

        if (authError) {
            return NextResponse.json({ error: authError.message }, { status: 500 });
        }

        const userId = authData.user.id;

        // 3. Assign role
        await supabase.from('user_roles').insert({ user_id: userId, role });

        // 4. Create profile
        if (role === 'caretaker') {
            await supabase.from('caretakers').insert({
                id: userId,
                name,
                username: cleanUsername,
                email: realEmail || null,
                phone: phone || null,
            });
        } else if (role === 'owner') {
            await supabase.from('owners').insert({
                user_id: userId,
                name,
                username: cleanUsername,
                email: realEmail || null,
                phone: phone || null,
            });
        }

        await audit(supabase, actor?.id, null, 'owner_added', { username: cleanUsername });
        await pushToAdmins(supabase, 'New owner login created', cleanUsername, actor?.id);
        return NextResponse.json({ success: true, userId, role });
    } catch (error) {
        console.error('User creation error:', error);
        return NextResponse.json({ error: 'Failed to create user' }, { status: 500 });
    }
}

// List users by role
export async function GET(request: NextRequest) {
    try {
        const { adminClient, error: reqError, status } = await requireAdmin();
        if (reqError || !adminClient) return NextResponse.json({ error: reqError }, { status });
        const supabase = adminClient;
        const { searchParams } = new URL(request.url);
        const role = searchParams.get('role');

        if (role === 'owner') {
            const { data } = await supabase
                .from('owners')
                .select('*')
                .order('created_at', { ascending: false });
            return NextResponse.json({ data });
        }

        if (role === 'caretaker') {
            const { data } = await supabase
                .from('caretakers')
                .select('*')
                .order('created_at', { ascending: false });
            return NextResponse.json({ data });
        }

        if (role === 'call_operator' || role === 'admin') {
            const { data: roles } = await supabase
                .from('user_roles')
                .select('*')
                .eq('role', role);

            const targetIds = roles?.map(r => r.user_id) || [];

            if (targetIds.length === 0) {
                return NextResponse.json({ data: [] });
            }

            const { data: authUsers, error } = await supabase.auth.admin.listUsers();
            if (error) throw error;

            const users = authUsers.users
                .filter(u => targetIds.includes(u.id))
                .map(u => ({
                    id: u.id,
                    name: u.app_metadata?.name || u.email?.split('@')[0] || 'Unknown',
                    email: u.email,
                    phone: u.user_metadata?.phone || u.phone || null,
                    created_at: u.created_at
                }));

            return NextResponse.json({ data: users });
        }

        // All roles
        const { data } = await supabase
            .from('user_roles')
            .select('*')
            .order('role');
        return NextResponse.json({ data });
    } catch (error) {
        console.error('User list error:', error);
        return NextResponse.json({ error: 'Failed to list users' }, { status: 500 });
    }
}

// Update an owner's details, payout account or password. Only owners: staff logins are handled in
// Settings, so this can never quietly move another admin's login to a new address.
export async function PATCH(request: NextRequest) {
    try {
        const { adminClient, user: actor, error: reqError, status } = await requireAdmin();
        if (reqError || !adminClient) return NextResponse.json({ error: reqError }, { status });
        const supabase = adminClient;
        const { id, owner_id, name, phone, email, password, paystack_subaccount_code } = await request.json();

        const { data: owner } = await supabase.from('owners').select('id, name, user_id, paystack_subaccount_code').eq('id', id || owner_id || '').maybeSingle();
        if (!owner) return NextResponse.json({ error: 'Owner not found' }, { status: 404 });

        if (password !== undefined) {
            if (typeof password !== 'string' || password.length < 12 || password.length > 72) return NextResponse.json({ error: 'Password must be at least 12 characters' }, { status: 400 });
            if (!owner.user_id) return NextResponse.json({ error: 'This owner has no login' }, { status: 400 });
            await pushToAdmins(supabase, 'Password reset by an admin', `Owner ${owner.name}`, actor?.id);
            const { error } = await supabase.auth.admin.updateUserById(owner.user_id, { password });
            if (error) return NextResponse.json({ error: error.message }, { status: 400 });
            const { error: revokeErr } = await supabase.rpc('revoke_user_sessions', { target: owner.user_id });
            if (revokeErr) console.error('[owners] could not end sessions:', revokeErr.message);
            await audit(supabase, actor?.id, null, 'owner_password_reset', { name: owner.name });
            return NextResponse.json({ success: true });
        }

        const updates: Record<string, unknown> = {};
        if (name) updates.name = name;
        if (phone) updates.phone = phone;
        if (email) updates.email = email;
        const payoutChanged = paystack_subaccount_code !== undefined && (paystack_subaccount_code || null) !== (owner.paystack_subaccount_code || null);
        if (payoutChanged) updates.paystack_subaccount_code = paystack_subaccount_code || null;
        if (Object.keys(updates).length) {
            const { error } = await supabase.from('owners').update(updates).eq('id', owner.id);
            if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        }
        // where an owner's money is paid out, and where their login's resets go: never changed silently
        if (payoutChanged) await pushToAdmins(supabase, "Owner's payout account changed", String(name || owner.name), actor?.id);

        if (owner.user_id && (name || phone || email)) {
            const payload: Record<string, unknown> = {};
            if (name) payload.app_metadata = { name };
            if (name || phone) payload.user_metadata = { ...(name ? { name } : {}), ...(phone ? { phone } : {}) };
            if (email) payload.email = email;
            const { error } = await supabase.auth.admin.updateUserById(owner.user_id, payload);
            if (error) console.error('Owner login update error:', error.message);
            if (email) await pushToAdmins(supabase, "Owner's login email changed", `${owner.name}: ${email}`, actor?.id);
        }

        await audit(supabase, actor?.id, null, 'owner_changed', { name: name || owner.name, payout: payoutChanged, email: email || null });
        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('User update error:', error);
        return NextResponse.json({ error: 'Failed to update owner' }, { status: 500 });
    }
}

// End an owner's access: role gone, login blocked, signed out everywhere. Their properties and history stay.
export async function DELETE(request: NextRequest) {
    try {
        const { adminClient, user: actor, error: reqError, status } = await requireAdmin();
        if (reqError || !adminClient) return NextResponse.json({ error: reqError }, { status });
        const supabase = adminClient;
        const id = new URL(request.url).searchParams.get('id') || '';
        const { data: owner } = await supabase.from('owners').select('id, name, user_id').eq('id', id).maybeSingle();
        if (!owner) return NextResponse.json({ error: 'Owner not found' }, { status: 404 });
        if (!owner.user_id) return NextResponse.json({ error: 'This owner has no login' }, { status: 400 });

        await supabase.from('user_roles').delete().eq('user_id', owner.user_id).eq('role', 'owner');
        const { count } = await supabase.from('user_roles').select('user_id', { count: 'exact', head: true }).eq('user_id', owner.user_id);
        if (!count) {
            await supabase.auth.admin.updateUserById(owner.user_id, { ban_duration: '876000h' });
            const { error: revokeErr } = await supabase.rpc('revoke_user_sessions', { target: owner.user_id });
            if (revokeErr) console.error('[owners] could not end sessions:', revokeErr.message);
        }
        const { error } = await supabase.from('owners').update({ user_id: null }).eq('id', owner.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        await audit(supabase, actor?.id, null, 'owner_removed', { name: owner.name });
        await pushToAdmins(supabase, 'Owner login removed', owner.name, actor?.id);
        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Owner removal error:', error);
        return NextResponse.json({ error: 'Failed to remove owner' }, { status: 500 });
    }
}
