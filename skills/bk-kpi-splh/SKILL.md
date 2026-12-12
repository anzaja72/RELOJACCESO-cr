---
name: bk-kpi-splh
description: Calcula el SPLH (Sales Per Labor Hour / ventas por hora-hombre) de tiendas Burger King combinando las horas netas trabajadas descargadas del conector MCP de Reloj CR con las ventas netas diarias del POS. Úsela siempre que pregunten por ventas por hora trabajada, productividad por hora-hombre, SPLH diario o semanal, o qué días fueron más o menos productivos en una tienda o región.
---

# KPI: SPLH · Ventas por hora-hombre (Burger King + Reloj CR)

Mide cuántos pesos (o unidad monetaria configurada) vende la tienda por cada hora-hombre neta trabajada en piso:

$$\text{SPLH} = \frac{\text{Ventas netas}}{\text{Horas-hombre netas trabajadas}}$$

> Basada en principios de productividad QSR (*restaurant-ops-analyzer* y *daily-pulse*), adaptada a las horas netas (sin almuerzo) de Reloj CR.

## 1. Datos que descarga automáticamente de Reloj CR (MCP)

Use el conector **Reloj CR** antes de pedir datos de horas al usuario:
- `listar_sedes` (si el usuario pide por región o varias tiendas).
- `horas_semanales` con `detalle_por_dia: true` para cada semana del período consultado (y `sede` o `zona` si aplica).

## 2. Variables faltantes que debe solicitar al usuario

Reloj CR **no tiene datos del POS**. Si el usuario no los entregó, pídalos en un solo mensaje corto (puede verificar qué falta con `python3 scripts/bk_kpi.py faltantes splh --reloj reloj.json --externos externos.json`):

- **Obligatoria:** `ventas_dia` — Ventas netas diarias por tienda (sin IVA y sin propinas), en formato `{"AAAA-MM-DD": valor}` o pegadas desde Excel/POS.
- **Opcionales (mejoran el diagnóstico):**
  - `meta_splh`: meta de SPLH de la tienda (para calcular desviación % vs. meta).
  - `incluir_responsables`: `true` (por defecto) o `false` si desea excluir horas de `Gerente Junior` / `Coordinador de Turno` del denominador.

## 3. Flujo de ejecución

1. Descargue `horas_semanales` (`detalle_por_dia: true`) desde el MCP de Reloj CR y guárdelo en `reloj.json` (una semana o una lista `[semana1, semana2, ...]`).
2. Solicite al usuario las variables faltantes (`ventas_dia` y opcionales) si aún no las tiene, y guárdelas en `externos.json`.
   - Ejemplo mínimo de `externos.json`:
     ```json
     {
       "moneda": "COP",
       "tiendas": {
         "Buenavista": {
           "ventas_dia": { "2026-11-16": 7800000, "2026-11-17": 7250000 }
         }
       },
       "meta_splh": 110000
     }
     ```
3. Verifique faltantes:
   ```bash
   python3 scripts/bk_kpi.py faltantes splh --reloj reloj.json --externos externos.json
   ```
4. Calcule el KPI (no rehaga los cálculos a mano):
   ```bash
   python3 scripts/bk_kpi.py splh --reloj reloj.json --externos externos.json --json --csv splh_detalle.csv
   ```
   (También puede omitir `--json` para obtener el resumen en Markdown).

## 4. Formato de salida ejecutiva

Presente primero un resumen legible en 10 segundos y luego la tabla diaria si aporta valor:
1. **Veredicto por tienda:** SPLH consolidado del período, ventas totales, horas netas totales y comparación contra `meta_splh` (si fue informada).
2. **Extremos:** mejor día y peor día con su SPLH.
3. **Advertencias de calidad de dato:**
   - Si algún día tiene `incidencias > 0` en Reloj CR (ej. `sin_salida`), advierta que las horas de ese día están incompletas y el SPLH real puede estar sobreestimado.
   - Si hay `dias_sin_ventas`, aclare que esos días se excluyeron del consolidado para no sesgar el promedio.
4. **Siguiente acción:** si el peor día cayó muy por debajo de la meta, sugiera revisar `bk-kpi-cobertura-franja` o `bk-kpi-horas-ideales` para ese día.

## Reglas estrictas
- Nunca invente ventas ni metas. Si falta un día de ventas, repórtelo y exclúyalo del cálculo consolidado.
- Las horas provienen siempre de `trabajadas_netas_h` / `neto` de Reloj CR (almuerzo excluido).
