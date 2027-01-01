-- Double authentification (codes à usage unique, RFC 6238) et effacement des comptes.
-- Le secret est chiffré par l'application avec MFA_SECRET_KEY : une copie de la base seule ne permet pas de produire un code.

CREATE TABLE user_mfa (
  school_id  uuid NOT NULL,
  user_id    uuid PRIMARY KEY,
  secret     text NOT NULL,
  enabled_at timestamptz,              -- vide tant que le premier code n'a pas été vérifié
  last_step  bigint NOT NULL DEFAULT 0, -- dernier intervalle accepté : un code ne sert qu'une fois
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id) ON DELETE CASCADE
);

CREATE TABLE mfa_recovery_codes (
  school_id uuid NOT NULL,
  user_id   uuid NOT NULL,
  code_hash text NOT NULL,
  used_at   timestamptz,
  PRIMARY KEY (user_id, code_hash),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_mfa', 'mfa_recovery_codes'] LOOP
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (school_id = current_school()) WITH CHECK (school_id = current_school())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO edumanage_app', t);
  END LOOP;
END $$;

ALTER TABLE users ADD COLUMN anonymized_at timestamptz;
