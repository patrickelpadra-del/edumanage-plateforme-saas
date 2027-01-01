-- Isolation : le rôle applicatif (edumanage_app) est soumis à la RLS.
-- Le rôle est créé par l'outil de migration, avec le mot de passe de l'environnement.

CREATE FUNCTION current_school() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT nullif(current_setting('app.school_id', true), '')::uuid
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO edumanage_app;
GRANT EXECUTE ON FUNCTION current_school() TO edumanage_app;

DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND c.column_name = 'school_id' AND tb.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (school_id = current_school()) WITH CHECK (school_id = current_school())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO edumanage_app', t);
  END LOOP;
END $$;

ALTER TABLE schools ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON schools USING (id = current_school()) WITH CHECK (id = current_school());
GRANT SELECT ON schools TO edumanage_app;
-- Le statut, la formule et le code restent réservés à l'exploitant.
GRANT UPDATE (name, city, address, phone, email, timezone) ON schools TO edumanage_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON login_attempts TO edumanage_app;

-- Moindre privilège : suppression permise uniquement là où elle a un sens.
GRANT DELETE ON user_roles, sessions, access_tokens, push_subscriptions, class_subjects, assessments, grades,
  attendance_records, report_publications, report_cards, announcements, events, payment_allocations, notifications TO edumanage_app;

-- Historiques en ajout seul.
REVOKE UPDATE ON audit_logs, payment_events, messages, report_cards FROM edumanage_app;

-- Points d'entrée étroits avant que l'établissement ne soit connu ------------

CREATE FUNCTION auth_find_school(p_code text)
RETURNS TABLE (id uuid, name text, city text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.name, s.city, s.status FROM schools s WHERE s.code = lower(p_code)
$$;

CREATE FUNCTION auth_find_session(p_token_hash text)
RETURNS TABLE (session_id uuid, school_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.school_id FROM sessions s WHERE s.token_hash = p_token_hash AND s.expires_at > now()
$$;

CREATE FUNCTION auth_find_access_token(p_token_hash text)
RETURNS TABLE (token_id uuid, school_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.school_id FROM access_tokens t
  WHERE t.token_hash = p_token_hash AND t.used_at IS NULL AND t.expires_at > now()
$$;

CREATE FUNCTION payments_find_by_provider_ref(p_provider text, p_ref text)
RETURNS TABLE (payment_id uuid, school_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id, p.school_id FROM payments p WHERE p.provider = p_provider AND p.provider_ref = p_ref
$$;

CREATE FUNCTION payments_list_pending(p_limit integer)
RETURNS TABLE (payment_id uuid, school_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id, p.school_id FROM payments p
  WHERE p.status = 'en_attente' ORDER BY p.created_at LIMIT least(p_limit, 200)
$$;

-- Inscription d'un établissement : crée l'école en période d'essai.
CREATE FUNCTION auth_create_school(p_code text, p_name text, p_city text, p_trial_days integer)
RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO schools (code, name, city, trial_ends_on)
  VALUES (lower(p_code), p_name, p_city, current_date + p_trial_days) RETURNING id
$$;

REVOKE ALL ON FUNCTION auth_find_school(text), auth_find_session(text), auth_find_access_token(text),
  payments_find_by_provider_ref(text, text), payments_list_pending(integer),
  auth_create_school(text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_school(text), auth_find_session(text), auth_find_access_token(text),
  payments_find_by_provider_ref(text, text), payments_list_pending(integer),
  auth_create_school(text, text, text, integer) TO edumanage_app;
