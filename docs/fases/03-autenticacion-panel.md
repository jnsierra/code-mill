# Fase 3. Autenticación y cascarón del panel

## Objetivo

Que el panel exija inicio de sesión, respete roles y tenga la navegación completa con páginas vacías.

## Requisitos previos

Fase 2 terminada.

## Tareas

- [ ] Usuarios con contraseña (argon2) y sesión por cookie `HttpOnly`; protección CSRF en las rutas que modifican datos.
- [ ] Creación del primer administrador por comando o variable de entorno al arrancar.
- [ ] Roles `admin`, `operador`, `lector` aplicados en la API con un único punto de control.
- [ ] Registro de auditoría: utilidad que toda ruta administrativa usa.
- [ ] Panel: pantalla de inicio de sesión, layout con navegación (Tablero, Ejecuciones, Agentes, Skills, Proyectos, Runners, Secretos, Usuarios, Ajustes), cliente de API con TanStack Query, manejo de sesión vencida.
- [ ] Pantalla de Usuarios: crear, cambiar rol, desactivar.

## Fuera de alcance

Contenido de las demás pantallas. Inicio de sesión con Slack.

## Criterio de terminado

Un administrador inicia sesión y gestiona usuarios; un lector no puede entrar a pantallas de administración ni llamar sus rutas; cada cambio de usuario aparece en `audit_log`.

## Cómo verificar

Pruebas de API para cada rol. Recorrido manual en el navegador con un usuario de cada rol.

## Notas de cierre

_Pendiente._
