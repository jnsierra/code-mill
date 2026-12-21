# Fase 11. Linux/AWS

> **Aplazada.** Queda fuera de la versión 0.1. Se retoma después de la fase 24.
>
> Desde el 21 dic 2026 hay una guía para montar code-mill en un Ubuntu tal como está hoy (un solo equipo, panel solo en `localhost`, sin TLS): [`../guias/montar-en-ubuntu.md`](../guias/montar-en-ubuntu.md), con la skill `/montar-ubuntu`. No cierra ninguna tarea de esta fase y no se ha probado en Ubuntu; lo que se descubra al recorrerla se anota allí y aquí.

## Objetivo

Correr code-mill en el Linux de destino en AWS.

## Requisitos previos

Acceso al equipo de destino. No depende de las fases de la 0.1, pero si se hace después de ellas hay que decidir dónde corre la grabación: necesita un Mac con simulador, que el Linux de destino no tiene.

## Tareas

- [ ] Comprobar en el destino: Ubuntu 24.04 o superior y KVM disponible (`lsmod | grep kvm`). Una instancia EC2 normal o un Amazon WorkSpaces pueden no tenerlo.
- [ ] Si hay KVM: instalar `sbx` y usar el mismo driver.
- [ ] Si no hay KVM, elegir y documentar una opción:
  - cambiar a una instancia con virtualización anidada o bare metal
  - implementar el driver `docker` (contenedor normal, runner en contenedor con acceso al socket, credenciales como secretos); aislamiento más débil
  - sandboxes en la nube de Docker
- [ ] Revisar si los términos de las suscripciones de Claude y de ChatGPT permiten usarlas en un servicio que atiende a varios usuarios; si no, pasar a claves de API con `sbx secret set`.
- [ ] Almacenamiento de secretos de `sbx` en un Linux sin escritorio: queda en un archivo protegido solo por permisos; restringir el usuario del runner.
- [ ] Runner como servicio systemd con reinicio automático.
- [ ] Compose de producción: HTTPS para el panel, copias de seguridad de Postgres, clave maestra fuera del repo.
- [ ] Decidir si el panel se expone a internet o solo por VPN; si se expone, agregar inicio de sesión con Slack.
- [ ] Configurar `trustProxy` junto con el proxy TLS. Hoy, detrás de Docker, todas las peticiones llegan con la dirección de la red de Docker y el límite de intentos de inicio de sesión por dirección es en la práctica global.
- [ ] Servir el panel con TLS: fuera de `localhost` la cookie de sesión lleva `Secure` y sin TLS el navegador no la envía.
- [ ] Definir `PANEL_URL` con una dirección que los demás puedan abrir; hoy los enlaces que se publican en Slack apuntan a `localhost`.
- [ ] En el Mac, el runner tampoco arranca solo: dejarlo como servicio de launchd si el Mac sigue en uso (por la grabación).

## Fuera de alcance

Varios hosts de runners, alta disponibilidad.

## Criterio de terminado

El mismo Compose y un runner corren en el destino y pasa la verificación de punta a punta de `docs/arquitectura.md`.

## Cómo verificar

Repetir en el destino el recorrido manual de la sección "Verificación" de `docs/arquitectura.md` (panel, Slack, dos agentes). Reiniciar el equipo y comprobar que todo vuelve solo.

## Notas de cierre

_Pendiente._
