# Restablecer la contraseña de un usuario

- **Pedido:** 11 dic 2026. **Estado:** terminado (11 dic 2026), con pruebas automáticas.
- **Commits:** `37d60c2`.

## Qué se pidió

Que un superadmin pueda ponerle una contraseña nueva a cualquier cuenta desde el panel, sin tocar la base.

## Qué se hizo

- `PUT /api/users/:id/password` (ruta global, `access: 'superadmin'`), con el cuerpo `{ password }` validado por `resetPasswordRequestSchema`. Responde 204; 404 si la cuenta no existe; 400 si la contraseña no cumple la regla de longitud.
- Guarda el hash nuevo (argon2id) y **cierra todas las sesiones de esa cuenta**. Si el superadmin se la cambia a sí mismo, conserva solo la sesión con la que lo hizo.
- Audita `user.reset_password` como acción global (`projectId: null`), con el correo y cuántas sesiones se cerraron. Nunca la contraseña ni el hash.
- En la pantalla Usuarios, un botón por fila abre el campo de la contraseña nueva.

## Dónde vive

| Pieza | Archivo |
|---|---|
| Ruta | `apps/server/src/routes/users.ts` |
| Esquema de la petición | `packages/core/src/api.ts` (`resetPasswordRequestSchema`) |
| Pantalla | `apps/web/src/pages/UsersPage.tsx` |
| Pruebas | `apps/server/src/users.test.ts`; la ruta está también en `access.test.ts` y `secrets.test.ts` |

## Reglas que no se rompen

- Es de superadmin: un `admin` de proyecto y un operador reciben 403.
- Ninguna respuesta ni entrada de auditoría lleva la contraseña o el hash (`secrets.test.ts` lo vigila).
- Cambiar la contraseña cierra las sesiones: no lo quites, es lo que saca a quien tuviera la contraseña vieja.

## Qué falta

- No hay «olvidé mi contraseña» por correo ni cambio de la propia contraseña por un usuario que no sea superadmin: no se pidió.
