// Premium firm tools (Matter Pack, Stage Tracker). Deploy with JWT verification on:
//   supabase functions deploy premium-tools
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handle } from './handler.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

Deno.serve((req) => handle(req, {
  db,
  getUser: async (jwt) => { const { data, error } = await db.auth.getUser(jwt); return error || !data?.user ? null : { id: data.user.id }; },
}));
