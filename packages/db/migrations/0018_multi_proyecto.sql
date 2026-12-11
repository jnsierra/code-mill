-- Multi-proyecto (fase M1). Hecha a mano sobre lo que generó drizzle-kit, porque el backfill
-- tiene que ir entre "agregar la columna" y "volverla NOT NULL".
--
-- El proyecto por defecto (agentes sin ejecuciones ni corridas, skills y secretos sin uso,
-- flujos sin corridas ni agentes) llega en el parámetro de sesión `code_mill.default_project` (nombre o id), que fija
-- `runMigrations` desde `MIGRATION_DEFAULT_PROJECT`. Sin valor y con un solo proyecto, ese.
-- Si algo no se puede repartir sin adivinar, la migración aborta con la lista y no cambia nada
-- (drizzle corre todas las pendientes en una transacción).

CREATE TABLE "project_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "user_role" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_members_project_user_unique" UNIQUE("project_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "secrets" DROP CONSTRAINT "secrets_name_unique";--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT "agents_name_unique";--> statement-breakpoint
ALTER TABLE "flows" DROP CONSTRAINT "flows_name_unique";--> statement-breakpoint
ALTER TABLE "skills" DROP CONSTRAINT "skills_name_unique";--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT "agents_flow_id_flows_id_fk";
--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "is_superadmin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "engine_profile" text;--> statement-breakpoint
-- Nulas hasta el backfill; se vuelven NOT NULL más abajo.
ALTER TABLE "secrets" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "flows" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "project_id" uuid;--> statement-breakpoint
DO $mp$
DECLARE
  v_setting  text := nullif(btrim(coalesce(current_setting('code_mill.default_project', true), '')), '');
  v_default  uuid;
  v_count    int;
  v_problems text := '';
  v_part     text;
  v_report   text := '';
  rec        record;
BEGIN
  -- Proyecto por defecto.
  IF v_setting IS NOT NULL THEN
    SELECT id INTO v_default FROM projects WHERE name = v_setting OR id::text = v_setting;
    IF v_default IS NULL THEN
      RAISE EXCEPTION 'multi_proyecto: el proyecto por defecto "%" no existe', v_setting;
    END IF;
  ELSE
    SELECT count(*) INTO v_count FROM projects;
    IF v_count = 1 THEN SELECT id INTO v_default FROM projects; END IF;
  END IF;

  -- Regla 1: el proyecto de un agente lo deciden sus ejecuciones (runs). Haber sido el agente de
  -- cara de una corrida no decide: solo sirve de respaldo cuando el agente no tiene ninguna ejecución.
  CREATE TEMP TABLE _mp_agent ON COMMIT DROP AS
  SELECT x.agent_id, x.name, x.run_projs, x.face_projs,
         CASE WHEN cardinality(x.run_projs) > 0 THEN x.run_projs ELSE x.face_projs END AS projs
  FROM (
    SELECT a.id AS agent_id, a.name,
           (SELECT coalesce(array_agg(DISTINCT r.project_id), '{}') FROM runs r WHERE r.agent_id = a.id) AS run_projs,
           (SELECT coalesce(array_agg(DISTINCT fr.project_id), '{}') FROM flow_runs fr WHERE fr.agent_id = a.id) AS face_projs
    FROM agents a
  ) x;

  SELECT string_agg(format('  - agente %s tiene ejecuciones en %s', m.name,
           (SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM projects p WHERE p.id = ANY (m.run_projs))), E'\n' ORDER BY m.name)
    INTO v_part FROM _mp_agent m WHERE cardinality(m.run_projs) > 1;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 1: agentes con ejecuciones en más de un proyecto:\n' || v_part;
  END IF;

  SELECT string_agg(format('  - agente %s no tiene ejecuciones y fue agente de cara de corridas en %s', m.name,
           (SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM projects p WHERE p.id = ANY (m.face_projs))), E'\n' ORDER BY m.name)
    INTO v_part FROM _mp_agent m WHERE cardinality(m.run_projs) = 0 AND cardinality(m.face_projs) > 1;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 1: agentes sin ejecuciones que fueron agente de cara en más de un proyecto:\n' || v_part;
  END IF;

  -- Regla 2: sin ejecuciones, al proyecto por defecto.
  CREATE TEMP TABLE _mp_agent_project ON COMMIT DROP AS
  SELECT agent_id, name, CASE WHEN cardinality(projs) = 1 THEN projs[1] WHEN cardinality(projs) = 0 THEN v_default END AS project_id,
         cardinality(projs) = 0 AS by_default
  FROM _mp_agent WHERE cardinality(projs) <= 1;

  SELECT string_agg('  - ' || name, E'\n' ORDER BY name) INTO v_part FROM _mp_agent_project WHERE project_id IS NULL;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 2: agentes sin ejecuciones y no hay proyecto por defecto (define MIGRATION_DEFAULT_PROJECT):\n' || v_part;
  END IF;

  -- Agentes que cita cada flujo: los pasos Agente y Revisión de cualquier versión. Tenerlo
  -- asignado (agente de cara) no es citarlo: eso va aparte, más abajo.
  CREATE TEMP TABLE _mp_flow_agent ON COMMIT DROP AS
  SELECT DISTINCT fv.flow_id, s -> 'config' ->> 'agent' AS agent_name
  FROM flow_versions fv, jsonb_array_elements(fv.definition -> 'steps') s
  WHERE s ->> 'type' IN ('agent', 'review') AND s -> 'config' ->> 'agent' IS NOT NULL;

  -- Regla 4: el flujo va al proyecto de sus corridas; sin corridas, al de los agentes que cita;
  -- si ninguno de esos tiene proyecto, al de los agentes que lo tienen asignado; sin nada, al por defecto.
  CREATE TEMP TABLE _mp_flow ON COMMIT DROP AS
  SELECT x.flow_id, x.name, x.run_projs, x.cited_projs, x.assigned_projs,
         CASE WHEN cardinality(x.cited_projs) > 0 THEN x.cited_projs ELSE x.assigned_projs END AS agent_projs
  FROM (
    SELECT f.id AS flow_id, f.name,
           (SELECT coalesce(array_agg(DISTINCT fr.project_id), '{}') FROM flow_runs fr WHERE fr.flow_id = f.id) AS run_projs,
           (SELECT coalesce(array_agg(DISTINCT ap.project_id), '{}')
              FROM _mp_flow_agent fa JOIN _mp_agent_project ap ON ap.name = fa.agent_name
             WHERE fa.flow_id = f.id AND ap.project_id IS NOT NULL) AS cited_projs,
           (SELECT coalesce(array_agg(DISTINCT ap.project_id), '{}')
              FROM agents a JOIN _mp_agent_project ap ON ap.agent_id = a.id
             WHERE a.flow_id = f.id AND ap.project_id IS NOT NULL) AS assigned_projs
    FROM flows f
  ) x;

  SELECT string_agg(format('  - flujo %s tiene corridas en %s', m.name,
           (SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM projects p WHERE p.id = ANY (m.run_projs))), E'\n' ORDER BY m.name)
    INTO v_part FROM _mp_flow m WHERE cardinality(m.run_projs) > 1;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 4: flujos con corridas en más de un proyecto:\n' || v_part;
  END IF;

  CREATE TEMP TABLE _mp_flow_project ON COMMIT DROP AS
  SELECT flow_id, name,
         CASE WHEN cardinality(run_projs) = 1 THEN run_projs[1]
              WHEN cardinality(run_projs) = 0 AND cardinality(agent_projs) = 1 THEN agent_projs[1]
              WHEN cardinality(run_projs) = 0 AND cardinality(agent_projs) = 0 THEN v_default END AS project_id
  FROM _mp_flow WHERE cardinality(run_projs) <= 1;

  SELECT string_agg(format('  - flujo %s sin corridas cita agentes de varios proyectos: %s', m.name,
           (SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM projects p WHERE p.id = ANY (m.agent_projs))), E'\n' ORDER BY m.name)
    INTO v_part FROM _mp_flow m WHERE cardinality(m.run_projs) = 0 AND cardinality(m.cited_projs) > 1;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 4: flujos sin corridas que citan agentes de varios proyectos:\n' || v_part;
  END IF;

  SELECT string_agg(format('  - flujo %s sin corridas ni agentes citados con proyecto lo tienen asignado agentes de varios proyectos: %s', m.name,
           (SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM projects p WHERE p.id = ANY (m.assigned_projs))), E'\n' ORDER BY m.name)
    INTO v_part FROM _mp_flow m
   WHERE cardinality(m.run_projs) = 0 AND cardinality(m.cited_projs) = 0 AND cardinality(m.assigned_projs) > 1;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 4: flujos sin corridas asignados a agentes de varios proyectos:\n' || v_part;
  END IF;

  -- Regla 4: los agentes que un flujo cita en sus pasos quedan en su mismo proyecto.
  SELECT string_agg(format('  - flujo %s (%s) cita al agente %s, que queda en %s', fp.name,
           (SELECT p.name FROM projects p WHERE p.id = fp.project_id), ap.name,
           coalesce((SELECT p.name FROM projects p WHERE p.id = ap.project_id), '(sin proyecto)')), E'\n' ORDER BY fp.name, ap.name)
    INTO v_part
  FROM _mp_flow_project fp
  JOIN _mp_flow_agent fa ON fa.flow_id = fp.flow_id
  JOIN _mp_agent_project ap ON ap.name = fa.agent_name
  WHERE fp.project_id IS NOT NULL AND ap.project_id IS NOT NULL AND ap.project_id <> fp.project_id;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 4: agentes de un flujo que quedarían en otro proyecto que el flujo:\n' || v_part;
  END IF;

  -- El flujo de cada corrida queda en el proyecto de la corrida. Al agente de cara no se le
  -- exige: la historia de una corrida no se reescribe (lanzar una nueva sí lo exigirá, en la M3).
  SELECT string_agg(format('  - corrida %s (proyecto %s) del flujo %s', fr.id,
           (SELECT p.name FROM projects p WHERE p.id = fr.project_id),
           (SELECT name FROM flows WHERE id = fr.flow_id)), E'\n')
    INTO v_part
  FROM flow_runs fr
  JOIN _mp_flow_project fp ON fp.flow_id = fr.flow_id
  WHERE fp.project_id IS DISTINCT FROM fr.project_id;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nCorridas cuyo flujo quedaría en otro proyecto:\n' || v_part;
  END IF;

  -- Ejecuciones cuyo agente quedaría en otro proyecto.
  SELECT string_agg(format('  - %s ejecuciones del agente %s en %s, y el agente queda en %s', x.n, x.aname, x.pname, x.apname), E'\n')
    INTO v_part
  FROM (
    SELECT count(*) AS n, ap.name AS aname, (SELECT name FROM projects WHERE id = r.project_id) AS pname,
           (SELECT name FROM projects WHERE id = ap.project_id) AS apname
    FROM runs r JOIN _mp_agent_project ap ON ap.agent_id = r.agent_id
    WHERE ap.project_id IS DISTINCT FROM r.project_id
    GROUP BY ap.name, r.project_id, ap.project_id
  ) x;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nEjecuciones cuyo agente quedaría en otro proyecto:\n' || v_part;
  END IF;

  -- Regla 3: cada secreto sigue a lo que lo cita (Slack del agente; MCP y APIs de sus versiones).
  CREATE TEMP TABLE _mp_secret_use ON COMMIT DROP AS
  SELECT DISTINCT s.secret_id, ap.project_id, ap.name AS agent_name
  FROM (
    SELECT a.id AS agent_id, a.slack_bot_token_secret_id AS secret_id FROM agents a WHERE a.slack_bot_token_secret_id IS NOT NULL
    UNION
    SELECT a.id, a.slack_app_token_secret_id FROM agents a WHERE a.slack_app_token_secret_id IS NOT NULL
    UNION
    SELECT av.agent_id, (jsonb_path_query(av.mcp_servers, 'lax $.**.secretId') #>> '{}')::uuid FROM agent_versions av
    UNION
    SELECT av.agent_id, (jsonb_path_query(av.external_apis, 'lax $.**.secretId') #>> '{}')::uuid FROM agent_versions av
  ) s
  JOIN _mp_agent_project ap ON ap.agent_id = s.agent_id
  WHERE EXISTS (SELECT 1 FROM secrets WHERE id = s.secret_id);

  SELECT string_agg(format('  - secreto %s lo usan agentes de %s', sc.name,
           (SELECT string_agg(DISTINCT p.name || ' (' || u2.agent_name || ')', ', ')
              FROM _mp_secret_use u2 JOIN projects p ON p.id = u2.project_id WHERE u2.secret_id = sc.id)), E'\n' ORDER BY sc.name)
    INTO v_part
  FROM secrets sc
  WHERE (SELECT count(DISTINCT project_id) FROM _mp_secret_use u WHERE u.secret_id = sc.id AND u.project_id IS NOT NULL) > 1;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 3: secretos usados por agentes de más de un proyecto:\n' || v_part;
  END IF;

  CREATE TEMP TABLE _mp_secret_project ON COMMIT DROP AS
  SELECT sc.id AS secret_id, sc.name,
         coalesce((SELECT min(u.project_id::text)::uuid FROM _mp_secret_use u WHERE u.secret_id = sc.id AND u.project_id IS NOT NULL), v_default) AS project_id,
         NOT EXISTS (SELECT 1 FROM _mp_secret_use u WHERE u.secret_id = sc.id) AS by_default
  FROM secrets sc;

  SELECT string_agg('  - ' || name, E'\n' ORDER BY name) INTO v_part FROM _mp_secret_project WHERE project_id IS NULL;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 3: secretos sin uso y no hay proyecto por defecto:\n' || v_part;
  END IF;

  -- Regla 5: una skill que usan dos proyectos no se duplica en silencio.
  CREATE TEMP TABLE _mp_skill_use ON COMMIT DROP AS
  SELECT DISTINCT x.skill_id, x.project_id, x.via FROM (
    SELECT avs.skill_id, ap.project_id, 'agente ' || ap.name AS via
    FROM agent_version_skills avs
    JOIN agent_versions av ON av.id = avs.agent_version_id
    JOIN _mp_agent_project ap ON ap.agent_id = av.agent_id
    UNION
    SELECT sv.skill_id, r.project_id, 'ejecución en ' || (SELECT name FROM projects WHERE id = r.project_id)
    FROM run_skills rs JOIN runs r ON r.id = rs.run_id JOIN skill_versions sv ON sv.id = rs.skill_version_id
    UNION
    SELECT (jsonb_path_query(av.external_apis, 'lax $.**.skillId') #>> '{}')::uuid, ap.project_id, 'API externa de ' || ap.name
    FROM agent_versions av JOIN _mp_agent_project ap ON ap.agent_id = av.agent_id
  ) x
  WHERE x.project_id IS NOT NULL AND EXISTS (SELECT 1 FROM skills WHERE id = x.skill_id);

  SELECT string_agg(format('  - skill %s la usan %s', sk.name,
           (SELECT string_agg(DISTINCT (SELECT name FROM projects WHERE id = u2.project_id) || ' [' || u2.via || ']', '; ')
              FROM _mp_skill_use u2 WHERE u2.skill_id = sk.id)), E'\n' ORDER BY sk.name)
    INTO v_part
  FROM skills sk
  WHERE (SELECT count(DISTINCT project_id) FROM _mp_skill_use u WHERE u.skill_id = sk.id) > 1;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 5: skills usadas desde más de un proyecto (decidir a mano; no se duplican):\n' || v_part;
  END IF;

  CREATE TEMP TABLE _mp_skill_project ON COMMIT DROP AS
  SELECT sk.id AS skill_id, sk.name,
         coalesce((SELECT min(u.project_id::text)::uuid FROM _mp_skill_use u WHERE u.skill_id = sk.id), v_default) AS project_id,
         NOT EXISTS (SELECT 1 FROM _mp_skill_use u WHERE u.skill_id = sk.id) AS by_default
  FROM skills sk;

  SELECT string_agg('  - ' || name, E'\n' ORDER BY name) INTO v_part FROM _mp_skill_project WHERE project_id IS NULL;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 2: skills sin uso y no hay proyecto por defecto:\n' || v_part;
  END IF;

  -- Sin flujos con proyecto por defecto cuando falta (flujo sin corridas ni agentes).
  SELECT string_agg('  - ' || name, E'\n' ORDER BY name) INTO v_part FROM _mp_flow_project WHERE project_id IS NULL;
  IF v_part IS NOT NULL THEN
    v_problems := v_problems || E'\nRegla 4: flujos sin corridas ni agentes y no hay proyecto por defecto:\n' || v_part;
  END IF;

  IF v_problems <> '' THEN
    RAISE EXCEPTION E'multi_proyecto: la migración no puede repartir lo existente sin adivinar. No se cambió nada.%', v_problems;
  END IF;

  -- Reparto final, antes de aplicarlo (sale en el registro de la migración).
  FOR rec IN
    SELECT p.name,
      (SELECT count(*) FROM _mp_agent_project x WHERE x.project_id = p.id) AS agentes,
      (SELECT count(*) FROM _mp_agent_project x WHERE x.project_id = p.id AND x.by_default) AS agentes_def,
      (SELECT count(*) FROM _mp_skill_project x WHERE x.project_id = p.id) AS skills,
      (SELECT count(*) FROM _mp_skill_project x WHERE x.project_id = p.id AND x.by_default) AS skills_def,
      (SELECT count(*) FROM _mp_flow_project x WHERE x.project_id = p.id) AS flujos,
      (SELECT count(*) FROM _mp_secret_project x WHERE x.project_id = p.id) AS secretos,
      (SELECT count(*) FROM _mp_secret_project x WHERE x.project_id = p.id AND x.by_default) AS secretos_def,
      (SELECT count(*) FROM runs x WHERE x.project_id = p.id) AS ejecuciones,
      (SELECT count(*) FROM flow_runs x WHERE x.project_id = p.id) AS corridas
    FROM projects p ORDER BY p.name
  LOOP
    v_report := v_report || format(E'\n  %-22s agentes %s (%s por defecto) | skills %s (%s por defecto) | flujos %s | secretos %s (%s por defecto) | ejecuciones %s (no cambian) | corridas %s (no cambian)',
      rec.name, rec.agentes, rec.agentes_def, rec.skills, rec.skills_def, rec.flujos, rec.secretos, rec.secretos_def, rec.ejecuciones, rec.corridas);
  END LOOP;
  RAISE NOTICE E'multi_proyecto: reparto final por proyecto%', v_report;
  FOR rec IN
    SELECT 'agente' AS tipo, x.name, p.name AS proyecto, x.by_default FROM _mp_agent_project x JOIN projects p ON p.id = x.project_id
    UNION ALL SELECT 'skill', x.name, p.name, x.by_default FROM _mp_skill_project x JOIN projects p ON p.id = x.project_id
    UNION ALL SELECT 'flujo', x.name, p.name, false FROM _mp_flow_project x JOIN projects p ON p.id = x.project_id
    UNION ALL SELECT 'secreto', x.name, p.name, x.by_default FROM _mp_secret_project x JOIN projects p ON p.id = x.project_id
    ORDER BY 1, 3, 2
  LOOP
    RAISE NOTICE 'multi_proyecto:   % % -> %', rec.tipo, rec.name, rec.proyecto || CASE WHEN rec.by_default THEN ' (por defecto)' ELSE '' END;
  END LOOP;

  -- Un agente cuyo flujo asignado queda en otro proyecto se queda sin flujo, y se avisa.
  SELECT string_agg(format('agente %s, flujo %s (proyecto %s)', ap.name, fp.name,
           (SELECT p.name FROM projects p WHERE p.id = fp.project_id)), '; ' ORDER BY ap.name)
    INTO v_part
  FROM agents a
  JOIN _mp_agent_project ap ON ap.agent_id = a.id
  JOIN _mp_flow_project fp ON fp.flow_id = a.flow_id
  WHERE ap.project_id <> fp.project_id;
  IF v_part IS NOT NULL THEN
    RAISE NOTICE 'multi_proyecto: flujos desasignados: %', v_part;
  END IF;

  -- Aplicar.
  UPDATE agents a SET flow_id = NULL
    FROM _mp_agent_project ap, _mp_flow_project fp
   WHERE ap.agent_id = a.id AND fp.flow_id = a.flow_id AND ap.project_id <> fp.project_id;
  UPDATE agents a SET project_id = x.project_id FROM _mp_agent_project x WHERE x.agent_id = a.id;
  UPDATE skills s SET project_id = x.project_id FROM _mp_skill_project x WHERE x.skill_id = s.id;
  UPDATE flows f SET project_id = x.project_id FROM _mp_flow_project x WHERE x.flow_id = f.id;
  UPDATE secrets s SET project_id = x.project_id FROM _mp_secret_project x WHERE x.secret_id = s.id;

  -- Usuarios: los admins actuales son superadmin; todos son miembros, con su rol actual, de cada
  -- proyecto que recibió datos o ya tenía ejecuciones (hoy todos ven todo; la M2 lo acota).
  UPDATE users SET is_superadmin = true WHERE role = 'admin';
  INSERT INTO project_members (project_id, user_id, role)
  SELECT p.id, u.id, u.role
  FROM projects p CROSS JOIN users u
  WHERE EXISTS (SELECT 1 FROM agents WHERE project_id = p.id)
     OR EXISTS (SELECT 1 FROM skills WHERE project_id = p.id)
     OR EXISTS (SELECT 1 FROM flows WHERE project_id = p.id)
     OR EXISTS (SELECT 1 FROM secrets WHERE project_id = p.id)
     OR EXISTS (SELECT 1 FROM runs WHERE project_id = p.id);

  -- Auditoría: lo que se puede atribuir a un proyecto lo lleva; lo demás se queda global (nulo).
  UPDATE audit_log al SET project_id = a.project_id FROM agents a WHERE al.entity_type = 'agent' AND al.entity_id = a.id::text;
  UPDATE audit_log al SET project_id = s.project_id FROM skills s WHERE al.entity_type = 'skill' AND al.entity_id = s.id::text;
  UPDATE audit_log al SET project_id = f.project_id FROM flows f WHERE al.entity_type = 'flow' AND al.entity_id = f.id::text;
  UPDATE audit_log al SET project_id = s.project_id FROM secrets s WHERE al.entity_type = 'secret' AND al.entity_id = s.id::text;
  UPDATE audit_log al SET project_id = r.project_id FROM runs r WHERE al.entity_type = 'run' AND al.entity_id = r.id::text;
  UPDATE audit_log al SET project_id = r.project_id FROM flow_runs r WHERE al.entity_type = 'flow_run' AND al.entity_id = r.id::text;
  UPDATE audit_log al SET project_id = p.id FROM projects p WHERE al.entity_type = 'project' AND al.entity_id = p.id::text;
END
$mp$;
--> statement-breakpoint
ALTER TABLE "secrets" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "flows" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "skills" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_members_user_id_idx" ON "project_members" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flows" ADD CONSTRAINT "flows_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_project_id_idx" ON "audit_log" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_project_name_unique" UNIQUE("project_id","name");--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_project_name_unique" UNIQUE("project_id","name");--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_project_id_id_unique" UNIQUE("project_id","id");--> statement-breakpoint
ALTER TABLE "flows" ADD CONSTRAINT "flows_project_name_unique" UNIQUE("project_id","name");--> statement-breakpoint
ALTER TABLE "flows" ADD CONSTRAINT "flows_project_id_id_unique" UNIQUE("project_id","id");--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_project_name_unique" UNIQUE("project_id","name");--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_project_id_id_unique" UNIQUE("project_id","id");--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_project_flow_fk" FOREIGN KEY ("project_id","flow_id") REFERENCES "public"."flows"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_project_flow_fk" FOREIGN KEY ("project_id","flow_id") REFERENCES "public"."flows"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- flow_runs no lleva clave compuesta con su agente de cara: un agente pudo dar la cara a una
-- corrida de otro proyecto antes de esta migración, y esa historia no se reescribe. Queda la
-- simple `flow_runs_agent_id_agents_id_fk`.
ALTER TABLE "runs" ADD CONSTRAINT "runs_project_agent_fk" FOREIGN KEY ("project_id","agent_id") REFERENCES "public"."agents"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Lo que una clave foránea compuesta no alcanza (drizzle no lo expresa; solo vive aquí).
-- 1) Los secretos de Slack de un agente son de su mismo proyecto.
CREATE FUNCTION "agents_same_project_secrets"() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF EXISTS (SELECT 1 FROM secrets s WHERE s.id IN (NEW.slack_bot_token_secret_id, NEW.slack_app_token_secret_id) AND s.project_id <> NEW.project_id) THEN
    RAISE EXCEPTION 'El secreto de Slack de un agente tiene que ser de su mismo proyecto' USING ERRCODE = '23514', CONSTRAINT = 'agents_slack_secrets_same_project';
  END IF;
  RETURN NEW;
END $f$;--> statement-breakpoint
CREATE TRIGGER "agents_same_project_secrets" BEFORE INSERT OR UPDATE OF project_id, slack_bot_token_secret_id, slack_app_token_secret_id ON "agents" FOR EACH ROW EXECUTE FUNCTION "agents_same_project_secrets"();--> statement-breakpoint
-- 2) Una skill asignada a un agente es del proyecto del agente.
CREATE FUNCTION "agent_version_skills_same_project"() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF (SELECT a.project_id FROM agent_versions av JOIN agents a ON a.id = av.agent_id WHERE av.id = NEW.agent_version_id)
     IS DISTINCT FROM (SELECT s.project_id FROM skills s WHERE s.id = NEW.skill_id) THEN
    RAISE EXCEPTION 'Una skill asignada a un agente tiene que ser de su mismo proyecto' USING ERRCODE = '23514', CONSTRAINT = 'agent_version_skills_same_project';
  END IF;
  RETURN NEW;
END $f$;--> statement-breakpoint
CREATE TRIGGER "agent_version_skills_same_project" BEFORE INSERT OR UPDATE ON "agent_version_skills" FOR EACH ROW EXECUTE FUNCTION "agent_version_skills_same_project"();--> statement-breakpoint
-- 3) Agentes, skills, flujos y secretos no cambian de proyecto: pasar uno a otro proyecto es
-- clonarlo (M6), no editarlo, porque sus versiones, sus ejecuciones y lo que lo cita se quedarían atrás.
CREATE FUNCTION "forbid_project_change"() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'No se puede cambiar el proyecto de %', TG_TABLE_NAME USING ERRCODE = '23514', CONSTRAINT = TG_TABLE_NAME || '_project_immutable';
END $f$;--> statement-breakpoint
CREATE TRIGGER "agents_project_immutable" BEFORE UPDATE OF project_id ON "agents" FOR EACH ROW WHEN (OLD.project_id IS DISTINCT FROM NEW.project_id) EXECUTE FUNCTION "forbid_project_change"();--> statement-breakpoint
CREATE TRIGGER "skills_project_immutable" BEFORE UPDATE OF project_id ON "skills" FOR EACH ROW WHEN (OLD.project_id IS DISTINCT FROM NEW.project_id) EXECUTE FUNCTION "forbid_project_change"();--> statement-breakpoint
CREATE TRIGGER "flows_project_immutable" BEFORE UPDATE OF project_id ON "flows" FOR EACH ROW WHEN (OLD.project_id IS DISTINCT FROM NEW.project_id) EXECUTE FUNCTION "forbid_project_change"();--> statement-breakpoint
CREATE TRIGGER "secrets_project_immutable" BEFORE UPDATE OF project_id ON "secrets" FOR EACH ROW WHEN (OLD.project_id IS DISTINCT FROM NEW.project_id) EXECUTE FUNCTION "forbid_project_change"();
