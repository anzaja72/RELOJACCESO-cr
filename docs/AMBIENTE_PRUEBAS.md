# Ambiente de prueba

Reloj CR tiene un ambiente de prueba aparte de producción, en **AWS Lightsail** (`relojacceso-pruebas`, Ohio):

| | |
|---|---|
| Web | https://3-20-121-12.sslip.io/login |
| Tablet | https://3-20-121-12.sslip.io/kiosco |
| Servidor | `ubuntu@3.20.121.12` (llave por defecto de Lightsail us-east-2), carpeta `/opt/relojacceso` |
| Usuarios | Nueve usuarios por rol y PIN de supervisor en el documento «accesos-pruebas» (Drive, carpeta «Reloj CR - Ambiente de pruebas»). No se escriben aquí |
| Datos | Solo datos de prueba (modo SANDBOX). **Nunca copiar datos de producción aquí** |

El procedimiento de actualización está en el servidor, en `/opt/relojacceso/ACTUALIZAR.md`.

## Actualizar con el repositorio privado

El servidor de prueba no tiene credenciales de GitHub. La rama se lleva desde el equipo del desarrollador con un *bundle* de git:

```bash
git bundle create /tmp/reloj.bundle claude/ajustes-valeria && scp -i ~/Downloads/LightsailDefaultKey-us-east-2.pem /tmp/reloj.bundle ubuntu@3.20.121.12:/tmp/
```

En el servidor:

```bash
cd /opt/relojacceso && git fetch /tmp/reloj.bundle claude/ajustes-valeria && git merge --ff-only FETCH_HEAD && docker compose -f docker-compose.yml -f docker-compose.pruebas.yml up -d --build
```

El build tarda 4 a 5 minutos. Compruebe con `curl -s https://3-20-121-12.sslip.io/api/health`.
