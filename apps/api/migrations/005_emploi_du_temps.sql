-- Emploi du temps : les heures de la journée par cycle, puis les cours placés dans la semaine.
-- La base refuse elle-même deux cours en même temps pour une classe ou pour un enseignant.

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE FUNCTION minutes(p_from time, p_to time) RETURNS int4range
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT int4range((extract(epoch FROM p_from) / 60)::int, (extract(epoch FROM p_to) / 60)::int)
$$;
GRANT EXECUTE ON FUNCTION minutes(time, time) TO edumanage_app;

CREATE TABLE timetable_slots (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  cycle            school_cycle NOT NULL,
  starts_at        time NOT NULL,
  ends_at          time NOT NULL,
  kind             text NOT NULL DEFAULT 'cours' CHECK (kind IN ('cours', 'pause')),
  UNIQUE (school_id, id),
  UNIQUE (school_id, id, academic_year_id, starts_at, ends_at),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  CONSTRAINT timetable_slots_overlap EXCLUDE USING gist (academic_year_id WITH =, cycle WITH =, minutes(starts_at, ends_at) WITH &&) DEFERRABLE
);

ALTER TABLE classes ADD UNIQUE (school_id, id, academic_year_id);
ALTER TABLE class_subjects ADD UNIQUE (school_id, id, class_id);
ALTER TABLE class_subjects ADD UNIQUE (school_id, id, teacher_id);

-- Brouillon tant que timetable_published_at est vide. timetable_changed_at : modifié depuis la publication, pas encore annoncé.
ALTER TABLE classes ADD COLUMN timetable_published_at timestamptz;
ALTER TABLE classes ADD COLUMN timetable_changed_at timestamptz;

-- L'année, l'enseignant et les heures sont recopiés ici pour que la base puisse comparer les cours entre eux.
-- Les clés étrangères composées les gardent identiques à la source, y compris quand elle change (ON UPDATE CASCADE).
CREATE TABLE lessons (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  class_id         uuid NOT NULL,
  class_subject_id uuid NOT NULL,
  teacher_id       uuid,
  slot_id          uuid NOT NULL,
  day              smallint NOT NULL CHECK (day BETWEEN 1 AND 6), -- 1 = lundi, 6 = samedi
  starts_at        time NOT NULL,
  ends_at          time NOT NULL,
  room             text CHECK (length(room) BETWEEN 1 AND 40),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, class_id, academic_year_id) REFERENCES classes (school_id, id, academic_year_id),
  FOREIGN KEY (school_id, class_subject_id, class_id) REFERENCES class_subjects (school_id, id, class_id),
  FOREIGN KEY (school_id, class_subject_id, teacher_id) REFERENCES class_subjects (school_id, id, teacher_id) ON UPDATE CASCADE,
  FOREIGN KEY (school_id, slot_id, academic_year_id, starts_at, ends_at) REFERENCES timetable_slots (school_id, id, academic_year_id, starts_at, ends_at) ON UPDATE CASCADE,
  CONSTRAINT lessons_class_overlap EXCLUDE USING gist (class_id WITH =, day WITH =, minutes(starts_at, ends_at) WITH &&) DEFERRABLE,
  CONSTRAINT lessons_teacher_overlap EXCLUDE USING gist (academic_year_id WITH =, teacher_id WITH =, day WITH =, minutes(starts_at, ends_at) WITH &&) WHERE (teacher_id IS NOT NULL) DEFERRABLE
);
CREATE INDEX lessons_course ON lessons (class_subject_id);
CREATE INDEX lessons_slot ON lessons (slot_id);

REVOKE ALL ON timetable_slots, lessons FROM PUBLIC;
ALTER TABLE timetable_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE lessons ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON timetable_slots USING (school_id = current_school()) WITH CHECK (school_id = current_school());
CREATE POLICY tenant_isolation ON lessons USING (school_id = current_school()) WITH CHECK (school_id = current_school());
GRANT SELECT, INSERT, UPDATE, DELETE ON timetable_slots, lessons TO edumanage_app;
