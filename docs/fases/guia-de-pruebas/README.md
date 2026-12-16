# Revisar una corrida desde el panel: buscar, guía de pruebas y feedback

Trabajo añadido, fuera de la numeración. Para revisar el branch de una corrida (por ejemplo `code-mill/c69319a8`, caso DA-69) sin salir del panel: encontrar la corrida, ver qué probar paso a paso, marcar resultados y enviar feedback. Todo el texto para personas es corto y concreto.

Decisiones (14 dic 2026): la guía la arma un agente de sistema que lee el branch; el feedback es resultado por paso más el informe del analista que ya existe (`informe-de-corrida.md`); la búsqueda es un cuadro único, con filtros de estado y flujo y «solo la última de cada caso».

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| G1 | [G1-buscar.md](G1-buscar.md) | Buscar la corrida por caso, branch, id o título | Terminada (14 dic 2026) |
| G2 | [G2-guia.md](G2-guia.md) | Agente `guia-de-pruebas` y su guía (`guia.json`) por corrida | Terminada (14 dic 2026); falta la prueba real con `sbx` |
| G3 | [G3-pantalla.md](G3-pantalla.md) | Pantalla «Qué probar»: resultado por paso y feedback al analista | Terminada (14 dic 2026); falta revisarla en el navegador |
| G4 | [G4-md-ia-local.md](G4-md-ia-local.md) | Camino feliz primero y MD para la IA local (todo local / backend en la nube) | Hecha (16 dic 2026); falta probarla con el agente real y `sbx` |
