-- Multi-proyecto, fase M2: el rol global deja de existir. Desde la 0018 cada persona tiene su
-- rol en `project_members` (uno por proyecto) y los que eran `admin` quedaron con
-- `is_superadmin`; ya nada lee `users.role`. El tipo `user_role` sigue: lo usa `project_members`.
ALTER TABLE "users" DROP COLUMN "role";
