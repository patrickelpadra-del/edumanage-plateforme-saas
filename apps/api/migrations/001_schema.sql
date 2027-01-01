-- Schéma initial. Toutes les tables d'établissement portent school_id et une
-- contrainte UNIQUE (school_id, id) qui sert de cible aux clés étrangères composées :
-- une ligne ne peut donc jamais référencer une ligne d'un autre établissement.

CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE TYPE user_role AS ENUM ('admin', 'teacher', 'parent', 'student');
CREATE TYPE school_cycle AS ENUM ('maternelle', 'primaire', 'secondaire');

CREATE TABLE schools (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  city          text NOT NULL DEFAULT 'Kinshasa',
  address       text,
  phone         text,
  email         text,
  timezone      text NOT NULL DEFAULT 'Africa/Kinshasa' CHECK (timezone IN ('Africa/Kinshasa', 'Africa/Lubumbashi')),
  status        text NOT NULL DEFAULT 'trial' CHECK (status IN ('trial', 'active', 'suspended')),
  plan          text NOT NULL DEFAULT 'essai',
  trial_ends_on date,
  is_demo       boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id           uuid NOT NULL REFERENCES schools(id),
  full_name           text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 120),
  phone               text CHECK (phone ~ '^\+[0-9]{8,15}$'),
  email               text CHECK (email = lower(email)),
  username            text CHECK (username = lower(username)),
  password_hash       text,
  status              text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
  last_login_at       timestamptz,
  terms_accepted_at   timestamptz,
  terms_version       text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, phone),
  UNIQUE (school_id, email),
  UNIQUE (school_id, username),
  CHECK (coalesce(phone, email, username) IS NOT NULL),
  CHECK (status <> 'active' OR password_hash IS NOT NULL)
);

CREATE TABLE user_roles (
  school_id uuid NOT NULL,
  user_id   uuid NOT NULL,
  role      user_role NOT NULL,
  PRIMARY KEY (user_id, role),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id) ON DELETE CASCADE
);

CREATE TABLE teachers (
  school_id  uuid NOT NULL,
  user_id    uuid PRIMARY KEY,
  speciality text,
  on_leave   boolean NOT NULL DEFAULT false,
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id) ON DELETE CASCADE
);

CREATE TABLE parents (
  school_id  uuid NOT NULL,
  user_id    uuid PRIMARY KEY,
  address    text,
  occupation text,
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id) ON DELETE CASCADE
);

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id    uuid NOT NULL,
  user_id      uuid NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  active_role  user_role NOT NULL,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id) ON DELETE CASCADE
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE access_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id  uuid NOT NULL,
  user_id    uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id) ON DELETE CASCADE
);
CREATE INDEX access_tokens_user ON access_tokens (user_id);

-- Tentatives de connexion, par empreinte (école + identifiant). Hors établissement :
-- un identifiant inexistant se verrouille comme un vrai et ne révèle donc rien.
CREATE TABLE login_attempts (
  key_hash     text PRIMARY KEY,
  failures     integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Organisation pédagogique ---------------------------------------------------

CREATE TABLE academic_years (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id  uuid NOT NULL REFERENCES schools(id),
  label      text NOT NULL,
  starts_on  date NOT NULL,
  ends_on    date NOT NULL,
  is_current boolean NOT NULL DEFAULT false,
  UNIQUE (school_id, id),
  UNIQUE (school_id, label),
  CHECK (ends_on > starts_on)
);
CREATE UNIQUE INDEX one_current_year ON academic_years (school_id) WHERE is_current;

-- Secondaire : 2 semestres ; primaire et maternelle : 3 trimestres.
-- weight : une période compte 1, un examen compte 2 (maxima doublés).
CREATE TABLE grading_periods (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  cycle            school_cycle NOT NULL,
  term_no          smallint NOT NULL CHECK (term_no BETWEEN 1 AND 3),
  term_label       text NOT NULL,
  label            text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('periode', 'examen')),
  weight           smallint NOT NULL CHECK (weight IN (1, 2)),
  position         smallint NOT NULL,
  UNIQUE (school_id, id),
  UNIQUE (academic_year_id, cycle, position),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id)
);

CREATE TABLE classes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  option_name      text,
  cycle            school_cycle NOT NULL,
  capacity         integer CHECK (capacity BETWEEN 1 AND 300),
  head_teacher_id  uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (academic_year_id, name),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, head_teacher_id) REFERENCES users (school_id, id)
);

CREATE TABLE subjects (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  name      text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  UNIQUE (school_id, id),
  UNIQUE (school_id, name)
);

CREATE TABLE class_subjects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id  uuid NOT NULL,
  class_id   uuid NOT NULL,
  subject_id uuid NOT NULL,
  teacher_id uuid,
  max_points integer NOT NULL DEFAULT 20 CHECK (max_points BETWEEN 5 AND 500),
  UNIQUE (school_id, id),
  UNIQUE (class_id, subject_id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, teacher_id) REFERENCES users (school_id, id)
);
CREATE INDEX class_subjects_teacher ON class_subjects (teacher_id);

CREATE TABLE students (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id   uuid NOT NULL REFERENCES schools(id),
  matricule   text NOT NULL,
  last_name   text NOT NULL CHECK (length(last_name) BETWEEN 1 AND 60),
  middle_name text,
  first_name  text NOT NULL CHECK (length(first_name) BETWEEN 1 AND 60),
  gender      text CHECK (gender IN ('F', 'M')),
  birth_date  date,
  birth_place text,
  address     text,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'anonymized')),
  user_id     uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (school_id, matricule),
  UNIQUE (user_id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id)
);

CREATE TABLE enrollments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid NOT NULL,
  student_id       uuid NOT NULL,
  class_id         uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  enrolled_on      date NOT NULL DEFAULT current_date,
  left_on          date,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'transferred', 'left')),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id)
);
CREATE UNIQUE INDEX one_active_enrollment ON enrollments (student_id, academic_year_id) WHERE status = 'active';
CREATE INDEX enrollments_class ON enrollments (class_id) WHERE status = 'active';

CREATE TABLE student_guardians (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id    uuid NOT NULL,
  student_id   uuid NOT NULL,
  parent_id    uuid NOT NULL,
  relationship text NOT NULL CHECK (relationship IN ('mere', 'pere', 'tuteur', 'autre')),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'revoked')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz,
  decided_by   uuid,
  UNIQUE (school_id, id),
  UNIQUE (student_id, parent_id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, parent_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, decided_by) REFERENCES users (school_id, id)
);
CREATE INDEX guardians_parent ON student_guardians (parent_id);

-- Présences ------------------------------------------------------------------

CREATE TABLE attendance_sheets (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id  uuid NOT NULL,
  class_id   uuid NOT NULL,
  day        date NOT NULL,
  version    integer NOT NULL DEFAULT 1,
  taken_by   uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (class_id, day),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, taken_by) REFERENCES users (school_id, id)
);
CREATE INDEX attendance_day ON attendance_sheets (school_id, day);

CREATE TABLE attendance_records (
  school_id  uuid NOT NULL,
  sheet_id   uuid NOT NULL,
  student_id uuid NOT NULL,
  status     text NOT NULL CHECK (status IN ('present', 'absent', 'late', 'excused')),
  note       text CHECK (length(note) <= 200),
  PRIMARY KEY (sheet_id, student_id),
  FOREIGN KEY (school_id, sheet_id) REFERENCES attendance_sheets (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id)
);
CREATE INDEX attendance_student ON attendance_records (student_id);

-- Évaluations et bulletins ---------------------------------------------------

CREATE TABLE assessments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid NOT NULL,
  class_subject_id uuid NOT NULL,
  period_id        uuid NOT NULL,
  title            text NOT NULL CHECK (length(title) BETWEEN 2 AND 100),
  max_score        numeric(6,2) NOT NULL CHECK (max_score > 0 AND max_score <= 500),
  given_on         date NOT NULL,
  published_at     timestamptz,
  version          integer NOT NULL DEFAULT 1,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, class_subject_id) REFERENCES class_subjects (school_id, id),
  FOREIGN KEY (school_id, period_id) REFERENCES grading_periods (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id)
);
CREATE INDEX assessments_class_subject ON assessments (class_subject_id, period_id);

CREATE TABLE grades (
  school_id     uuid NOT NULL,
  assessment_id uuid NOT NULL,
  student_id    uuid NOT NULL,
  score         numeric(6,2) CHECK (score >= 0),
  is_absent     boolean NOT NULL DEFAULT false,
  updated_by    uuid NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (assessment_id, student_id),
  CHECK (NOT (is_absent AND score IS NOT NULL)),
  FOREIGN KEY (school_id, assessment_id) REFERENCES assessments (school_id, id) ON DELETE CASCADE,
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, updated_by) REFERENCES users (school_id, id)
);
CREATE INDEX grades_student ON grades (student_id);

CREATE TABLE report_publications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id    uuid NOT NULL,
  class_id     uuid NOT NULL,
  term_no      smallint NOT NULL,
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (class_id, term_no),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, published_by) REFERENCES users (school_id, id)
);

CREATE TABLE report_cards (
  school_id      uuid NOT NULL,
  publication_id uuid NOT NULL,
  student_id     uuid NOT NULL,
  data           jsonb NOT NULL,
  PRIMARY KEY (publication_id, student_id),
  FOREIGN KEY (school_id, publication_id) REFERENCES report_publications (school_id, id) ON DELETE CASCADE,
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id)
);

-- Finances -------------------------------------------------------------------

CREATE TABLE counters (
  school_id uuid NOT NULL REFERENCES schools(id),
  name      text NOT NULL,
  value     bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (school_id, name)
);

CREATE TABLE fees (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  label            text NOT NULL CHECK (length(label) BETWEEN 2 AND 100),
  amount_fc        bigint NOT NULL CHECK (amount_fc BETWEEN 100 AND 1000000000),
  due_on           date NOT NULL,
  cycle            school_cycle,
  class_id         uuid,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CHECK (cycle IS NULL OR class_id IS NULL),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id)
);

CREATE TABLE invoices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid NOT NULL,
  student_id       uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  fee_id           uuid,
  label            text NOT NULL,
  amount_fc        bigint NOT NULL CHECK (amount_fc > 0),
  discount_fc      bigint NOT NULL DEFAULT 0 CHECK (discount_fc >= 0),
  discount_reason  text,
  due_on           date NOT NULL,
  cancelled_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  UNIQUE (fee_id, student_id),
  CHECK (discount_fc <= amount_fc),
  CHECK (discount_fc = 0 OR discount_reason IS NOT NULL),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, fee_id) REFERENCES fees (school_id, id)
);
CREATE INDEX invoices_student ON invoices (student_id);

CREATE TABLE payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id       uuid NOT NULL,
  student_id      uuid NOT NULL,
  amount_fc       bigint NOT NULL CHECK (amount_fc > 0),
  method          text NOT NULL CHECK (method IN ('especes', 'banque', 'mobile_money')),
  status          text NOT NULL CHECK (status IN ('en_attente', 'confirme', 'echoue', 'expire', 'annule')),
  receipt_no      text,
  payer_name      text,
  reference       text,
  operator        text,
  payer_phone     text,
  provider        text,
  provider_ref    text,
  is_simulated    boolean NOT NULL DEFAULT false,
  idempotency_key uuid NOT NULL,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  confirmed_at    timestamptz,
  expires_at      timestamptz,
  failure_reason  text,
  voided_at       timestamptz,
  voided_by       uuid,
  void_reason     text,
  UNIQUE (school_id, id),
  UNIQUE (school_id, idempotency_key),
  UNIQUE (school_id, receipt_no),
  UNIQUE (provider, provider_ref),
  CHECK (status NOT IN ('confirme', 'annule') OR (receipt_no IS NOT NULL AND confirmed_at IS NOT NULL)),
  CHECK (status <> 'annule' OR (voided_at IS NOT NULL AND void_reason IS NOT NULL)),
  CHECK (method <> 'mobile_money' OR provider IS NOT NULL),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, voided_by) REFERENCES users (school_id, id)
);
CREATE INDEX payments_student ON payments (student_id);
CREATE INDEX payments_pending ON payments (created_at) WHERE status = 'en_attente';
CREATE INDEX payments_recent ON payments (school_id, created_at DESC);

CREATE TABLE payment_allocations (
  school_id  uuid NOT NULL,
  payment_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  amount_fc  bigint NOT NULL CHECK (amount_fc > 0),
  PRIMARY KEY (payment_id, invoice_id),
  FOREIGN KEY (school_id, payment_id) REFERENCES payments (school_id, id),
  FOREIGN KEY (school_id, invoice_id) REFERENCES invoices (school_id, id)
);
CREATE INDEX allocations_invoice ON payment_allocations (invoice_id);

CREATE TABLE payment_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  school_id  uuid NOT NULL,
  payment_id uuid NOT NULL,
  source     text NOT NULL CHECK (source IN ('initiation', 'webhook', 'verification', 'utilisateur')),
  outcome    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id, payment_id) REFERENCES payments (school_id, id)
);

-- Communication --------------------------------------------------------------

CREATE TABLE announcements (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id  uuid NOT NULL,
  title      text NOT NULL CHECK (length(title) BETWEEN 2 AND 120),
  body       text NOT NULL CHECK (length(body) BETWEEN 2 AND 4000),
  category   text NOT NULL CHECK (category IN ('information', 'pedagogie', 'finance', 'urgence')),
  audience   text NOT NULL CHECK (audience IN ('tous', 'parents', 'enseignants', 'eleves', 'classe')),
  class_id   uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  CHECK ((audience = 'classe') = (class_id IS NOT NULL)),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id)
);
CREATE INDEX announcements_recent ON announcements (school_id, created_at DESC);

CREATE TABLE events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id  uuid NOT NULL,
  title      text NOT NULL CHECK (length(title) BETWEEN 2 AND 120),
  location   text,
  starts_at  timestamptz NOT NULL,
  class_id   uuid,
  created_by uuid NOT NULL,
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id)
);
CREATE INDEX events_upcoming ON events (school_id, starts_at);

-- to_direction : fil partagé par toute la direction.
CREATE TABLE conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id       uuid NOT NULL,
  subject         text NOT NULL CHECK (length(subject) BETWEEN 2 AND 120),
  student_id      uuid,
  to_direction    boolean NOT NULL DEFAULT false,
  created_by      uuid NOT NULL,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id)
);

CREATE TABLE conversation_participants (
  school_id       uuid NOT NULL,
  conversation_id uuid NOT NULL,
  user_id         uuid NOT NULL,
  role            user_role NOT NULL,
  last_read_at    timestamptz,
  PRIMARY KEY (conversation_id, user_id),
  FOREIGN KEY (school_id, conversation_id) REFERENCES conversations (school_id, id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id)
);
CREATE INDEX participants_user ON conversation_participants (user_id);

CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id       uuid NOT NULL,
  conversation_id uuid NOT NULL,
  sender_id       uuid NOT NULL,
  body            text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id, conversation_id) REFERENCES conversations (school_id, id),
  FOREIGN KEY (school_id, sender_id) REFERENCES users (school_id, id)
);
CREATE INDEX messages_conversation ON messages (conversation_id, created_at);

-- role : espace dans lequel la notification a un sens (un enseignant peut être parent).
CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id  uuid NOT NULL,
  user_id    uuid NOT NULL,
  role       user_role NOT NULL,
  kind       text NOT NULL,
  title      text NOT NULL,
  body       text NOT NULL,
  link       text,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id) ON DELETE CASCADE
);
CREATE INDEX notifications_user ON notifications (user_id, created_at DESC);

CREATE TABLE push_subscriptions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id  uuid NOT NULL,
  user_id    uuid NOT NULL,
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  endpoint   text NOT NULL,
  p256dh     text NOT NULL,
  auth       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, endpoint),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id) ON DELETE CASCADE
);
CREATE INDEX push_user ON push_subscriptions (user_id);

-- Journal d'audit ------------------------------------------------------------

CREATE TABLE audit_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  school_id   uuid NOT NULL REFERENCES schools(id),
  actor_id    uuid,
  actor_role  user_role,
  action      text NOT NULL,
  entity_type text,
  entity_id   uuid,
  details     jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id, actor_id) REFERENCES users (school_id, id)
);
CREATE INDEX audit_recent ON audit_logs (school_id, id DESC);
