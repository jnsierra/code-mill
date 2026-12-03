# Fase 11. Linux/AWS

## Objetivo

Correr code-mill en el Linux de destino en AWS.

## Requisitos previos

Fase 10 terminada. Acceso al equipo de destino.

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

## Fuera de alcance

Varios hosts de runners, alta disponibilidad.

## Criterio de terminado

El mismo Compose y un runner corren en el destino y pasa la verificación de punta a punta de `docs/arquitectura.md`.

## Cómo verificar

Repetir en el destino las pruebas manuales de las fases 8, 9 y 10. Reiniciar el equipo y comprobar que todo vuelve solo.

## Notas de cierre

_Pendiente._
