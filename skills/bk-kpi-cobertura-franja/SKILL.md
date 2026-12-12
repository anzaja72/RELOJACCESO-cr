---
name: bk-kpi-cobertura-franja
description: Analiza hora por hora la cobertura real en piso (calculada desde las marcas de entrada, almuerzo y salida en Reloj CR) frente a las personas requeridas por las ventas de cada franja horaria en tiendas Burger King. Úsela cuando pregunten en qué horas del día sobra o falta personal, horas muertas, cuellos de botella en picos de almuerzo/cena o para redistribuir turnos por franja.
---

# KPI: Cobertura por franja horaria (Burger King + Reloj CR)

Reconstruye cuántas personas (horas-hombre) estuvieron efectivamente trabajando en cada hora del día (`00:00` a `23:00`) usando las marcaciones reales de entrada, salida a almuerzo, regreso y salida de Reloj CR, y las compara contra el requerimiento de la venta de esa misma hora.

> Basada en *restaurant-ops-analyzer*, *shift-schedule-builder* y *Dynamic-Restaurant-Workforce-Optimization*, resolviendo la limitación de auditorías diarias mediante desglose horario real desde Reloj CR.

## 1. Datos que descarga automáticamente de Reloj CR (MCP)

Use el conector **Reloj CR**:
- `horas_semanales` con `detalle_por_dia: true` (imprescindible porque trae `entrada`, `sale_almuerzo`, `regresa` y `salida` de cada día).

## 2. Variables faltantes que debe solicitar al usuario

Reloj CR no tiene ventas por hora ni la guía de dotación por volumen. Solicite al usuario:

- **Obligatoria 1:** `ventas_hora` — Reporte horario de ventas netas del POS por día y tienda: `{"AAAA-MM-DD": {"11": 520000, "12": 980000, ...}}`.
- **Obligatoria 2 (una de las dos):**
  - `guia_despliegue`: tramos `[{"ventas_hasta": monto, "personas": n}, ...]`, **o**
  - `meta_splh`: meta de SPLH (calcula `requeridas = ventas_de_la_hora ÷ meta_splh`).
- **Opcionales:**
  - `minimo_personas`: mínimo operativo por hora abierta (ej. `2` por seguridad/apertura-cierre).
  - `tolerancia_personas`: banda de tolerancia en personas (defecto `0.5`) para clasificar cada franja en `ok`, `sobra` o `falta`.

## 3. Flujo de ejecución

1. Descargue `horas_semanales` (`detalle_por_dia: true`) desde Reloj CR y guárdelo en `reloj.json`.
2. Solicite `ventas_hora` y la guía/meta al usuario y arme `externos.json`:
   ```json
   {
     "moneda": "COP",
     "tiendas": {
       "Buenavista": {
         "ventas_hora": {
           "2026-11-16": { "11": 520000, "12": 980000, "13": 900000 }
         }
       }
     },
     "guia_despliegue": [
       { "ventas_hasta": 200000, "personas": 2 },
       { "ventas_hasta": 500000, "personas": 4 },
       { "ventas_hasta": 1000000, "personas": 6 }
     ],
     "minimo_personas": 2
   }
   ```
3. Verifique faltantes:
   ```bash
   python3 scripts/bk_kpi.py faltantes franja --reloj reloj.json --externos externos.json
   ```
4. Ejecute el cálculo:
   ```bash
   python3 scripts/bk_kpi.py franja --reloj reloj.json --externos externos.json --json --csv franja_horaria.csv
   ```

## 4. Formato de salida ejecutiva

1. **Salud de cobertura:** `% de franjas OK`, total de `hh_sobrantes` (horas-hombre en exceso) y `hh_faltantes` (horas-hombre en déficit).
2. **Mapa de desajuste (Top 3–5):**
   - Franjas con mayor **sobra** (horas valle donde sobra personal → candidatas a recortar o mover).
   - Franjas con mayor **falta** (picos donde faltó gente → candidatas a reforzar o mover entradas/almuerzos).
3. **Patrón semanal (`patron_semanal`):** muestre los bloques repetitivos por día de la semana y hora (ej. «viernes 19:00–21:00 faltan 3 personas en promedio») para ajustar el próximo cronograma.
4. **Advertencia:** si `dias_sin_marcas_completas > 0`, advierta que esos días no tenían entrada/salida completa para reconstruir la franja.

## Reglas estrictas
- Un turno que cruza medianoche se imputa a la fecha en que inició el turno (misma regla de Reloj CR).
- El tiempo entre `sale_almuerzo` y `regresa` se descuenta de la cobertura en piso durante esas horas.
