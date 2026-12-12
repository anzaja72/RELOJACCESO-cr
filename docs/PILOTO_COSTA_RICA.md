# Piloto de Costa Rica: segunda instancia de Reloj

Un ambiente **aparte** de Reloj para el piloto de Costa Rica, en el mismo servidor del ambiente de pruebas (AWS Lightsail `relojacceso-pruebas`, ver [`AMBIENTE_PRUEBAS.md`](AMBIENTE_PRUEBAS.md)). No comparte base de datos, claves, usuarios ni rostros con ningún otro ambiente.

## 1. Qué cambia para Costa Rica

El país se elige **al construir la imagen** (`NEXT_PUBLIC_APP_COUNTRY=CR`), porque el navegador también debe conocer la zona horaria. Sin esa variable la app es la de Colombia, sin ningún cambio.

| Tema | Colombia (por defecto) | Costa Rica (`CR`) |
| --- | --- | --- |
| Zona horaria | `America/Bogota` (UTC−5) | `America/Costa_Rica` (UTC−6) |
| Formato de fechas y números | `es-CO` | `es-CR` |
| Feriados | Ley Emiliani (18 al año) | Pago obligatorio del Código de Trabajo, art. 148: 1 ene, Jueves y Viernes Santo, 11 abr, 1 may, 25 jul, 15 ago, 15 sep, 25 dic (`src/lib/cr-holidays.ts`) |
| Jornada (alertas) | 10 h diarias, 42 h semanales, tope de 12 h extras por semana | 12 h diarias (ordinaria + extra, art. 140), 48 h semanales (jornada diurna), sin tope semanal de extras |
| Noche | 19:00 a 6:00 | 19:00 a 5:00 (art. 136) |
| Hora extra | +25 % diurna, +75 % nocturna | +50 % (tiempo y medio, art. 139) |
| Trabajo en feriado | recargo festivo (Ley 2466) | doble en los de pago obligatorio |

**POR VALIDAR con el cliente y su abogado laboral** antes de usar los números para pagar a alguien:
- Los feriados del MTSS cambian de año en año (en 2026 no se trasladó ninguno; el 2 y el 31 de agosto y el 1 de diciembre son de pago no obligatorio y no cuentan como festivo en el cálculo).
- La jornada mixta (42 h) y la nocturna (36 h) tienen límites propios; la app aplica los de la diurna.
- Un domingo cuenta hoy como «dominical» aunque no sea el día de descanso de la persona.
- La exportación **Siesa** y los conceptos de nómina son de Colombia: en este ambiente **no aplican**. El piloto mide asistencia, turnos y horas por categoría; la liquidación de Costa Rica se define aparte.

## 2. Lo que ya está en el repositorio

| Archivo | Para qué |
| --- | --- |
| `Dockerfile` | Acepta `NEXT_PUBLIC_APP_COUNTRY` al construir |
| `deploy/costarica/docker-compose.cr.yml` | Proyecto `reloj-cr-piloto`: contenedor, volumen y secretos propios |
| `deploy/costarica/env.cr.ejemplo` | Plantilla de `.env.cr` |
| `scripts/preparar-cr.mjs` | Deja la base nueva lista: país, región, tienda, usuarios por perfil y límites de jornada |
| `scripts/costa-rica.test.mjs` | Prueba la zona horaria, los feriados y la jornada de cada país (corre con `npm test`) |

## 3. Montaje en el servidor (una sola vez)

Entre por SSH al servidor de pruebas (`ssh -i <llave> ubuntu@3.20.121.12`).

### Paso 0 · Ver cómo está montado el ambiente actual (solo lectura)
```bash
docker ps --format 'table {{.Names}}\t{{.Ports}}\t{{.Image}}'; free -m | head -2; df -h / | tail -1
ls /opt/relojacceso; cat /opt/relojacceso/docker-compose.pruebas.yml
```
No muestre ni pegue ningún `.env`. Con eso se ve qué proxy HTTPS publica `3-20-121-12.sslip.io` (Caddy, Traefik o nginx) y cuánta memoria y disco quedan: construir la imagen necesita unos 2 GB libres y 4 a 5 minutos.

### Paso 1 · Código del piloto
El servidor no tiene credenciales de GitHub: el código llega con un *bundle* (ver `AMBIENTE_PRUEBAS.md`). Desde su equipo:
```bash
git bundle create /tmp/reloj.bundle claude/ajustes-valeria && scp -i ~/Downloads/LightsailDefaultKey-us-east-2.pem /tmp/reloj.bundle ubuntu@3.20.121.12:/tmp/
```
En el servidor, un clon **propio** del piloto (así las versiones de Colombia y de Costa Rica se actualizan por separado):
```bash
git clone /opt/relojacceso /opt/reloj-costarica && cd /opt/reloj-costarica && git fetch /tmp/reloj.bundle claude/ajustes-valeria && git checkout -B claude/ajustes-valeria FETCH_HEAD
```

### Paso 2 · Secretos propios
```bash
cd /opt/reloj-costarica && cp deploy/costarica/env.cr.ejemplo .env.cr && chmod 600 .env.cr
for v in JWT_SECRET TEMPLATE_KEY; do sed -i "s|^$v=.*|$v=$(openssl rand -base64 48 | tr -d '\n/+=')|" .env.cr; done
sed -i "s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=$(openssl rand -base64 24 | tr -d '\n/+=')|; s|^SUPERVISOR_PIN=.*|SUPERVISOR_PIN=$(shuf -i 100000-999999 -n 1)|" .env.cr
```
No reutilice los secretos de otro ambiente. Guarde `.env.cr` en un gestor de contraseñas: `TEMPLATE_KEY` cifra los rostros y no se puede cambiar después de enrolar. (`ADMIN_PASSWORD` es la contraseña del superadmin: léala con `grep ^ADMIN_PASSWORD .env.cr` solo cuando la necesite.)

### Paso 3 · Construir y arrancar
```bash
cd /opt/reloj-costarica && docker compose -p reloj-cr-piloto -f deploy/costarica/docker-compose.cr.yml --env-file .env.cr up -d --build
curl -s http://127.0.0.1:47322/api/health
```
Debe responder `"timezone":"America/Costa_Rica"`. Si dice `America/Bogota`, la imagen no se construyó con el país (revise el `build.args` del compose).

### Paso 4 · Dirección con HTTPS
El nombre propuesto es `cr.3-20-121-12.sslip.io` (sslip.io apunta cualquier subnombre a la misma IP). Hay que agregar ese nombre al proxy HTTPS que ya publica el ambiente de pruebas, con destino `127.0.0.1:47322`. El bloque exacto depende del proxy (se ve en el Paso 0): con Caddy es una entrada nueva `cr.3-20-121-12.sslip.io { reverse_proxy 127.0.0.1:47322 }`. Las tablets y la cámara exigen HTTPS.

### Paso 5 · Preparar la base de Costa Rica
```bash
docker cp /opt/reloj-costarica/scripts/preparar-cr.mjs reloj-cr-piloto:/app/scripts/preparar-cr.mjs
docker exec -it -e PASSWORD="$(grep ^ADMIN_PASSWORD /opt/reloj-costarica/.env.cr | cut -d= -f2)" reloj-cr-piloto node scripts/preparar-cr.mjs
```
Muestra el plan y pide escribir `SI`. Crea el país, la región, la tienda `CR01` y un usuario por perfil (`zona.cr@`, `gerente.cr@`, `coordinador.cr@`, `rrhh.cr@`, `auditor.cr@`, `kiosco.cr@`, todos `@reloj.cr`) con contraseñas nuevas que se muestran **una sola vez**. Para otra tienda: `-e TIENDA_CODE=CR02 -e TIENDA_NOMBRE="…" -e TIENDA_CIUDAD="…"`. El script se niega a correr si el ambiente no es de Costa Rica o si ya hay trabajadores reales.

### Paso 6 · Cargar a la gente
Ingrese como `admin@reloj.cr` (con `ADMIN_PASSWORD`), renombre la tienda si hace falta y cargue a los trabajadores (Colaboradores, o la carga del maestro desde el asistente). Active la tablet en `/kiosco` con `kiosco.cr@reloj.cr`.

## 4. Actualizar el piloto
```bash
git bundle create /tmp/reloj.bundle <rama> && scp -i <llave> /tmp/reloj.bundle ubuntu@3.20.121.12:/tmp/
# en el servidor
cd /opt/reloj-costarica && docker exec reloj-cr-piloto node scripts/backup.mjs && git fetch /tmp/reloj.bundle <rama> && git merge --ff-only FETCH_HEAD && docker compose -p reloj-cr-piloto -f deploy/costarica/docker-compose.cr.yml --env-file .env.cr up -d --build
```

## 5. Lo que falta para un piloto formal
- **MCP de Costa Rica**: el conector (`mcp/`) es otro servicio y trae `America/Bogota` fijo; para usar Claude o ChatGPT con este ambiente hay que desplegar su propia instancia apuntando a `https://cr.3-20-121-12.sslip.io`.
- **Marca**: la instalación nueva arranca con la marca de Burger King Colombia; cámbiela en Ajustes si el cliente es otro.
- **Reglas de nómina de Costa Rica** (recargos, feriados trasladados, jornada acumulativa, exportación a su sistema de planillas): se definen con el cliente.
