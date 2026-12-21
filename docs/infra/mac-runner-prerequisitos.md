# mac-runner: prerequisitos (Fase 0)

> Los identificadores de la cuenta y de la red no están en este documento: donde dice `${AWS_…}`, el valor está en `.env.aws`, en la raíz del repo (sin versionar, 0600, y Claude Code pide autorización antes de leerlo). Para verlos: `cat .env.aws`.

Validación de solo lectura para montar un EC2 Mac (`mac-m4.metal`) al que se entre por SSH desde el Amazon WorkSpace. No se creó, cambió ni borró nada en AWS.

- Fecha: 18 dic 2026, 20:25 a 20:31 UTC.
- Cuenta `${AWS_ACCOUNT_ID}`, región `us-east-1`, perfil `banca-dev`.
- Se ejecutó desde un Mac (Darwin arm64), **no** desde el WorkSpace. Todo lo que exige probar desde el WorkSpace queda NO VERIFICABLE.

## Resultado: NO-GO

Dos condiciones del GO no se cumplen:

1. **No hay subred candidata.** La VPC no tiene NAT Gateway (la cuenta tampoco) y sus tres subredes envían `0.0.0.0/0` a un Internet Gateway. Un Mac sin IP pública en cualquiera de ellas no tendría salida a internet y no habría IP fija de salida para la AllowList de Auth0.
2. **Una SCP niega lanzar la instancia.** `ec2:RunInstances` con `mac-m4.metal` se rechaza con un deny explícito de la política de la organización `${AWS_SCP_POLICY_ID}`, sentencia `DenyRestrictedEC2InstanceTypes`.

**Riesgo de gasto.** Reservar el host (`ec2:AllocateHosts`) probablemente funcione aunque lanzar la instancia siga negado: serían 24 horas pagadas (29,52 USD) sin poder usar el host. No se reserva hasta que el dry-run de `RunInstances` con `mac-m4.metal` pase.

## Supuesto por confirmar

Confirmado el 21 dic 2026: el WorkSpace es `${AWS_WORKSPACE_ID}` (Ubuntu 24.04, IP `${AWS_WORKSPACE_PRIVATE_IP}`), el único de la cuenta.

## Tabla de requisitos

### A. Máquina y herramientas

| Requisito | Cómo se validó | Resultado | Acción |
|---|---|---|---|
| Dónde se ejecuta | `uname -a`, `hostname` | Mac (Darwin arm64), no el WorkSpace | Las pruebas de conexión se repiten desde el WorkSpace |
| AWS CLI v2 | `aws --version` | OK en el Mac (2.39.2). NO VERIFICABLE en el WorkSpace | Correr `aws --version` en el WorkSpace |
| jq | `jq --version` | OK en el Mac (1.7.1). NO VERIFICABLE en el WorkSpace | Correr `jq --version` en el WorkSpace |
| ssh | `ssh -V` | OK en el Mac (OpenSSH 10.5). NO VERIFICABLE en el WorkSpace | Correr `ssh -V` en el WorkSpace |
| remmina con plugin VNC (opcional) | `command -v remmina` | NO VERIFICABLE (se usa en el WorkSpace; en el Mac no está) | En el WorkSpace: `remmina --version` y `dpkg -l remmina-plugin-vnc` |
| Cuenta correcta | `sts get-caller-identity` | OK: `${AWS_ACCOUNT_ID}`, rol SSO `AWS_BASA_AdministratorAccess` | Ninguna |
| Región | `aws configure get region` | OK: `us-east-1` | Ninguna |
| Vigencia de la sesión SSO | `expiresAt` de la caché de SSO (solo ese campo) | OK: el token de acceso vence el 18 dic 2026 a las 21:22:24 UTC; hay token de refresco, así que el CLI lo renueva solo. El fin de la sesión del portal no se ve localmente | Si vence: `aws sso login --profile banca-dev` |

### B. Red del WorkSpace

| Requisito | Cómo se validó | Resultado | Acción |
|---|---|---|---|
| Ubicar el WorkSpace | `workspaces describe-workspaces` | OK con supuesto: `${AWS_WORKSPACE_ID}`, único de la cuenta | Confirmar que es el tuyo |
| Interfaz de red | `ec2 describe-network-interfaces` por IP `${AWS_WORKSPACE_PRIVATE_IP}` | OK: `${AWS_WORKSPACE_ENI_ID}`, VPC `${AWS_VPC_ID}` (`vpc-atl-sbx-us-east-1`, `10.210.0.0/16`), subred `${AWS_WORKSPACE_SUBNET_ID}` (`10.210.3.0/24`), zona `us-east-1c` (`use1-az4`) | Ninguna |
| Security group del WorkSpace | Misma consulta | OK: `${AWS_WORKSPACE_SG_ID}` (`${AWS_WORKSPACES_DIRECTORY_ID}_workspacesMembers`). No se toca | Será el origen de la regla SSH del SG `mac-runner` |
| Egress TCP 22 hacia la VPC | `ec2 describe-security-groups` | OK: egress de todo el tráfico a `0.0.0.0/0` | Ninguna |
| SSH real desde el WorkSpace | No se puede sin el Mac y sin estar en el WorkSpace | NO VERIFICABLE | Fase 3 |

Dato adicional: la interfaz del WorkSpace tiene IP pública (`${AWS_WORKSPACE_PUBLIC_IP}`, administrada por WorkSpaces; el directorio tiene el acceso a internet activado). Así sale hoy a internet: por el Internet Gateway, no por un NAT.

### C. Subred para el Mac

| Requisito | Cómo se validó | Resultado | Acción |
|---|---|---|---|
| Zonas con `mac-m4.metal` | `ec2 describe-instance-type-offerings` | OK: `us-east-1a`, `1b`, `1c`, `1d` | Ninguna |
| Subredes de la VPC | `ec2 describe-subnets`, `describe-route-tables` | Ver la tabla de abajo | Ninguna |
| Subred candidata (zona compatible, sin ruta a IGW, `0.0.0.0/0` a un NAT disponible, IP libres) | `describe-route-tables`, `describe-nat-gateways` | **FALTA**: ninguna cumple. Todas usan la tabla principal `${AWS_MAIN_ROUTE_TABLE_ID}`, con `0.0.0.0/0` hacia `${AWS_INTERNET_GATEWAY_ID}`. No existe ningún NAT Gateway en la cuenta y región | Decidir una de las opciones de «Qué hace falta» |
| NACL entre las dos subredes | `ec2 describe-network-acls` | OK para las subredes actuales: una sola NACL (`${AWS_DEFAULT_NACL_ID}`, la de por defecto) cubre las tres y permite todo en ambos sentidos. Una subred nueva habría que revisarla | Repetir si se crea una subred |
| IP elástica del NAT (AllowList de Auth0) | `describe-nat-gateways`, `describe-addresses` | **FALTA**: no hay NAT. La única IP elástica de la cuenta es de `sonarqube-poc` | Depende de la opción de red |

Subredes de `${AWS_VPC_ID}`:

| Subred | Nombre | Zona | CIDR | IP libres | Ruta `0.0.0.0/0` |
|---|---|---|---|---|---|
| `${AWS_SUBNET_01_ID}` | `sub-atl-sbx-us-east-1-01` | `us-east-1a` | `10.210.1.0/24` | 246 | Internet Gateway |
| `${AWS_SUBNET_02_ID}` | `sub-atl-sbx-us-east-1-02` | `us-east-1b` | `10.210.2.0/24` | 250 | Internet Gateway |
| `${AWS_WORKSPACE_SUBNET_ID}` (la del WorkSpace) | `sub-atl-sbx-us-east-1-03` | `us-east-1c` | `10.210.3.0/24` | 250 | Internet Gateway |

La tabla principal tiene además una ruta a `10.20.0.0/16` por el peering `${AWS_PEERING_ID}` (VPC `banca-digital-dev`) y el endpoint de S3 (gateway). Un peering no da salida a internet.

### D. Capacidad y costo

| Requisito | Cómo se validó | Resultado | Acción |
|---|---|---|---|
| Cuota de hosts mac-m4 (`L-2CBA8B92`) | `service-quotas get-service-quota` | OK: valor aplicado 5 (el de fábrica es 0), ajustable | No hace falta pedir aumento |
| Hosts Mac ya reservados | `ec2 describe-hosts` | OK: no hay ningún Dedicated Host | Ninguna |
| Capacidad real de hosts en la zona | Solo se sabe al reservar | NO VERIFICABLE | Si la reserva falla por capacidad, probar otra zona compatible |
| AMI oficial de macOS (`arm64_mac`, owner amazon) | `ec2 describe-images` | OK, ver abajo | Elegir versión de macOS |
| AMI soportada por el host | `describe-mac-hosts` exige un host ya reservado | NO VERIFICABLE | Fase 2, antes de lanzar |
| Precio del host | Pricing API, `HostUsage:mac-m4` | OK: 1,23 USD por hora | Ninguna |

AMI disponibles (las dos más recientes por familia):

| AMI | Nombre | Creada | macOS |
|---|---|---|---|
| `ami-0505fed48e65a710d` | `amzn-ec2-macos-26.7.3-20261120-024739-arm64` | 20 nov 2026 | Tahoe 26.7.3 (la más reciente por fecha) |
| `ami-0acf994e7f5bafbb5` | `amzn-ec2-macos-27.2.1-20261114-012310-arm64` | 14 nov 2026 | Golden Gate 27.2.1 (la versión mayor más nueva) |

Las dos traen un disco raíz gp3 de 100 GB sin cifrar en `/dev/sda1`; al lanzar se pide de 500 GB y cifrado.

Costos (Pricing API, `us-east-1`, bajo demanda):

| Concepto | Cálculo | Costo |
|---|---|---|
| Host, mínimo de 24 horas | 24 × 1,23 | 29,52 USD |
| Host, un mes (730 horas) | 730 × 1,23 | 897,90 USD |
| Disco gp3 de 500 GB (3000 IOPS y 125 MiB/s incluidos) | 500 × 0,08 | 40,00 USD al mes |
| NAT Gateway, si se crea uno | 730 × 0,045, más 0,045 USD por GB procesado | 32,85 USD al mes más tráfico |

La instancia no se cobra aparte: se paga el host.

### E. Seguridad y cifrado

| Requisito | Cómo se validó | Resultado | Acción |
|---|---|---|---|
| Cifrado por defecto de EBS | `ec2 get-ebs-encryption-by-default` | Apagado. No bloquea | Lanzar con `Encrypted=true` explícito en el disco |
| Llave KMS por defecto | `ec2 get-ebs-default-kms-key-id`, `kms describe-key` | OK: `alias/aws/ebs`, administrada por AWS y activa | No se necesitan `kms:CreateGrant` ni `kms:GenerateDataKey*` de una llave del cliente |
| Par de llaves `mac-runner` | `ec2 describe-key-pairs` | No existe | Se importa en la Fase 1 |
| Security group `mac-runner` | `ec2 describe-security-groups` | No existe | Se crea en la Fase 1 |
| Otros recursos con `Name=mac-runner` | `resourcegroupstaggingapi get-resources` | No hay ninguno | Ninguna |

### F. Permisos

El rol tiene `AdministratorAccess`, sin límite de permisos ni políticas en línea. `iam simulate-principal-policy` respondió `allowed` para todas las acciones, también para `RunInstances`, que el dry-run sí rechazó. Por eso el simulador no cuenta como prueba: lo que solo validó el simulador queda NO VERIFICABLE. Las SCP de la cuenta no se pueden listar con este rol (`organizations:ListPoliciesForTarget` da acceso denegado), así que puede haber otras restricciones.

| Acción | Cómo se validó | Resultado | Acción |
|---|---|---|---|
| `ec2:RunInstances` con `mac-m4.metal` | `run-instances --dry-run` y `sts decode-authorization-message` | **FALTA**: deny explícito de la SCP `${AWS_SCP_POLICY_ID}`, sentencia `DenyRestrictedEC2InstanceTypes` | Pedir la excepción (ver «Qué hace falta») |
| `ec2:RunInstances` en general | `--dry-run` con `t4g.micro`, también con tenancy `host` | OK: lo que se niega es el tipo de instancia, no la tenencia ni la subred | Ninguna |
| `ec2:AllocateHosts` | Solo simulador; el comando no admite `--dry-run` | NO VERIFICABLE | Se prueba al reservar, y eso cuesta |
| `ec2:ReleaseHosts` | Solo simulador; no admite `--dry-run` | NO VERIFICABLE | Se prueba al liberar |
| `ec2:DescribeHosts` | Llamada real | OK | Ninguna |
| `ec2:TerminateInstances` | `--dry-run` con un ID inexistente: falla por el ID antes de evaluar el permiso. No se probó contra instancias reales | NO VERIFICABLE | Se prueba con la instancia propia |
| `ec2:CreateSecurityGroup` | `--dry-run` con las dos etiquetas | OK | Ninguna |
| `ec2:AuthorizeSecurityGroupIngress` | `--dry-run` sobre el SG `default` de la VPC, con origen el SG del WorkSpace | OK | Ninguna |
| `ec2:ImportKeyPair` | `--dry-run` con las dos etiquetas | OK | Ninguna |
| `ec2:CreateTags` | `--dry-run` | OK | Ninguna |
| `servicequotas:RequestServiceQuotaIncrease` | Solo simulador | NO VERIFICABLE, y no hace falta: la cuota ya es 5 | Ninguna |
| `kms:CreateGrant`, `kms:GenerateDataKey*` | No aplican: la llave es de AWS | OK | Ninguna |
| Política de etiquetas | `organizations describe-effective-policy` | OK: ese tipo de política no está activo en la organización | Ninguna |

Para el dry-run de `ImportKeyPair` se generó una llave desechable en una carpeta temporal y se borró enseguida; no es `~/.ssh/ec2-mac`, que sigues generando tú.

## Qué hace falta

### 1. Excepción a la SCP (administrador de la organización, cuenta `${AWS_ORG_MANAGEMENT_ACCOUNT_ID}`)

La sentencia `DenyRestrictedEC2InstanceTypes` de la política `${AWS_SCP_POLICY_ID}` niega `ec2:RunInstances` cuando `ec2:InstanceType` es uno de: `mac1.*`, `mac2.*`, `*.metal`, y varias familias de GPU y HPC. `mac-m4.metal` cae en `*.metal`. Solo quedan fuera los roles `AWSReservedSSO_Escala24x7*`, `AWSControlTower*` y `AWSCloudFormationStackSetExecutionRole`. Los operadores de las condiciones se deducen: el mensaje decodificado trae claves y valores, no el operador.

Petición:

- Permitir `ec2:RunInstances` con `ec2:InstanceType = mac-m4.metal` en la cuenta `${AWS_ACCOUNT_ID}`, región `us-east-1`, para el rol `AWSReservedSSO_AWS_BASA_AdministratorAccess_*`; o agregar ese rol a la lista de excepciones de la sentencia.
- Confirmar que ninguna SCP niega `ec2:AllocateHosts`, `ec2:ReleaseHosts` ni `ec2:TerminateInstances` en esa cuenta.

Se comprueba sin costo repitiendo el dry-run de `RunInstances`.

### 2. Salida a internet por NAT (decisión tuya)

El diseño pide una subred privada con NAT y esa red no existe. Opciones:

| Opción | Qué implica | Costo | Observación |
|---|---|---|---|
| A. Red nueva para el Mac | Subred pública pequeña para el NAT, NAT Gateway con IP elástica, subred privada para el Mac y dos tablas de rutas nuevas. No se cambia nada de lo existente | 32,85 USD al mes más 0,045 USD por GB | Cumple el diseño y da IP fija para Auth0. Suma acciones IAM: `ec2:CreateSubnet`, `ec2:CreateRouteTable`, `ec2:CreateRoute`, `ec2:AssociateRouteTable`, `ec2:AllocateAddress`, `ec2:CreateNatGateway`, y para eliminar: `ec2:DeleteNatGateway`, `ec2:ReleaseAddress`, `ec2:DeleteRouteTable`, `ec2:DeleteSubnet`. No se validaron |
| B. Que redes cree la subred privada y el NAT | Lo mismo que A, hecho por quien administra la VPC | Igual | Si la VPC la gobierna otro equipo, es lo correcto |
| C. Mac en una subred actual con IP elástica | Sin NAT; la IP elástica sería la de la AllowList | Una IPv4 pública se cobra siempre, asociada o no: 0,005 USD por hora de lista, unos 3,65 USD al mes (sin confirmar en la Pricing API: la sesión venció). El NAT de las opciones A y B suma ese mismo cargo por su IP | Rompe el diseño («sin IP pública»). Es como salen hoy el WorkSpace y otras interfaces de la VPC |

Recomendación: A o B, según quién sea dueño de la VPC.

## Propuesta para cuando haya GO

- **Zona:** `us-east-1c` (`use1-az4`), la misma del WorkSpace y compatible con `mac-m4.metal`.
- **Subred:** una privada nueva en `us-east-1c`, dentro de `10.210.0.0/16` y fuera de `10.210.1.0/24` a `10.210.3.0/24`. El CIDR lo define quien administra la VPC.
- **AMI:** `ami-0505fed48e65a710d` (macOS Tahoe 26.7.3), la más reciente por fecha. Si el Xcode y el Maestro que usa el runner piden macOS 27, la alternativa es `ami-0acf994e7f5bafbb5`. Se vuelve a buscar la más reciente el día del lanzamiento.

## Condiciones del GO

| Condición | Estado |
|---|---|
| La cuenta es la correcta | Sí |
| La cuota aplicada es al menos 1 | Sí (5) |
| Hay una subred candidata | **No** |
| El SSH entre el WorkSpace y esa subred no está bloqueado | No se puede evaluar sin subred. En las subredes actuales, ni los security groups ni la NACL lo bloquean |
| Ningún permiso para reservar el host o lanzar la instancia está en FALTA | **No**: `ec2:RunInstances` con `mac-m4.metal` |

**NO-GO.** No se pasa a la Fase 1 hasta resolver los dos puntos.
