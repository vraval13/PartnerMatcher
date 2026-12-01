import { createClient } from "@/lib/supabase/server";

export async function GET() {
  const db = await createClient();

  const {
    data: { user },
    error: authError,
  } = await db.auth.getUser();

  if (authError || !user) {
    return Response.json({ error: "Sign in to view notifications." }, { status: 401 });
  }

  const { data, error } = await db
    .from("notifications")
    .select("id,type,title,body,metadata,is_read,created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) {
    return Response.json(
      { error: "Unable to load notifications." },
      { status: 503 }
    );
  }

  return Response.json({ notifications: data ?? [] });
}
