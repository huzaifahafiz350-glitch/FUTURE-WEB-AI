-- Tenant isolation enforced by PostgreSQL itself.
--
-- The API runs every tenant query as the role "fwai_tenant" with app.org_id set for that transaction
-- (see packages/database/src/index.ts). That role only sees rows of that organization, so a
-- forgotten WHERE clause cannot leak another tenant's data.
--
-- RLS is also on for every other table with no policy, which closes them to Supabase's public
-- "anon" and "authenticated" roles. The connection owner (API, worker) is not affected.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fwai_tenant') THEN
    CREATE ROLE fwai_tenant NOLOGIN NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT fwai_tenant TO %I', current_user);
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO fwai_tenant', current_schema());
END $$;

CREATE FUNCTION app_org_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename <> '_prisma_migrations' LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
  -- Tables that a workspace reads and writes. Deliberately missing: whatsapp_sessions, user_sessions,
  -- auth_tokens, local_credentials, system_secrets, system_errors, email_messages.
  FOR t IN SELECT unnest(ARRAY[
    'organization_members','invitations','whatsapp_accounts','contacts','conversations','conversation_notes','messages',
    'ai_settings','knowledge_entries','knowledge_versions','faq_entries','ai_response_cache','automation_rules',
    'automation_executions','api_keys','webhooks','webhook_deliveries','white_label_settings','files','notifications',
    'support_tickets','ticket_messages','support_access_grants','payments'
  ]) AS name LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO fwai_tenant', t.name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO fwai_tenant USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id())', t.name);
  END LOOP;
  -- Read only for a workspace: only trusted server code writes these.
  FOR t IN SELECT unnest(ARRAY['subscriptions','invoices','usage_counters','ai_usage_logs','api_logs','activity_logs']) AS name LOOP
    EXECUTE format('GRANT SELECT ON %I TO fwai_tenant', t.name);
    EXECUTE format('CREATE POLICY tenant_read ON %I FOR SELECT TO fwai_tenant USING (organization_id = app_org_id())', t.name);
  END LOOP;
END $$;

GRANT USAGE ON SEQUENCE support_tickets_number_seq TO fwai_tenant;

-- A workspace may submit a payment but never approve one.
REVOKE UPDATE, DELETE ON payments FROM fwai_tenant;
CREATE POLICY only_pending ON payments AS RESTRICTIVE FOR INSERT TO fwai_tenant WITH CHECK (status = 'PENDING' AND reviewed_by_id IS NULL);

GRANT SELECT, UPDATE (name, industry, knowledge_version) ON organizations TO fwai_tenant;
CREATE POLICY tenant_isolation ON organizations TO fwai_tenant USING (id = app_org_id()) WITH CHECK (id = app_org_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON roles, role_permissions TO fwai_tenant;
CREATE POLICY tenant_isolation ON roles TO fwai_tenant USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id() AND scope = 'ORGANIZATION');
CREATE POLICY tenant_isolation ON role_permissions TO fwai_tenant
  USING (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_id AND r.organization_id = app_org_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_id AND r.organization_id = app_org_id())
    AND EXISTS (SELECT 1 FROM permissions p WHERE p.key = permission_key AND p.scope = 'ORGANIZATION'));

GRANT SELECT ON permissions, subscription_plans TO fwai_tenant;
CREATE POLICY read_all ON permissions FOR SELECT TO fwai_tenant USING (true);
CREATE POLICY read_all ON subscription_plans FOR SELECT TO fwai_tenant USING (true);

-- Teammates' names and emails, nobody else's.
GRANT SELECT ON users, profiles TO fwai_tenant;
CREATE POLICY teammates ON users FOR SELECT TO fwai_tenant
  USING (EXISTS (SELECT 1 FROM organization_members m WHERE m.user_id = users.id AND m.organization_id = app_org_id()));
CREATE POLICY teammates ON profiles FOR SELECT TO fwai_tenant
  USING (EXISTS (SELECT 1 FROM organization_members m WHERE m.user_id = profiles.user_id AND m.organization_id = app_org_id()));

-- The audit trail can be added to but not rewritten. Retention cleanup sets app.allow_purge.
CREATE FUNCTION protect_activity_logs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.allow_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'activity_logs is append-only';
END $$;
CREATE TRIGGER activity_logs_append_only BEFORE UPDATE OR DELETE ON activity_logs FOR EACH ROW EXECUTE FUNCTION protect_activity_logs();
