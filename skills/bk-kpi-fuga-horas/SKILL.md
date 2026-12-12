---
name: bk-kpi-fuga-horas
description: Audita la fuga de horas por marcación (clock padding) en tiendas Burger King usando Reloj CR (MCP): entradas anticipadas antes del turno aprobado, salidas tardías después del cierre del turno y días trabajados sin turno o en descanso, valorizados en dinero. Úsela cuando pregunten por rellenos de reloj, salidas tarde, entradas antes de hora, horas pagadas sin autorización o fugas operativas de nómina.
---

# KPI: Fuga de horas por marcación (Burger King + Reloj CR)

Detecta y cuantifica en dinero los minutos trabajados fuera del cronograma aprobado en Reloj CR (*clock padding*):
- **Entradas anticipadas:** marcó entrada más de `tolerancia_min` antes de su turno aprobado.
- **Salidas tardías:** marcó salida más de `tolerancia_min` después de terminar su turno aprobado.
- **Trabajo sin turno / en descanso:** registró horas netas un día sin turno aprobado o programado como `descanso`.

> Basada en el diagnóstico de *clock padding* de *qsr-labor-leak-auditor*, automatizado directamente sobre las marcaciones y turnos de Reloj CR.

## 1. Datos que descarga automáticamente de Reloj CR (MCP)

Use el conector **Reloj CR**:
- `horas_semanales` con `detalle_por_dia: true` para las semanas a auditar (trae `turno`, `entrada`, `salida`, `neto`, `almuerzo_excedido_min` y `llegada_tarde_min`).

## 2. Variables faltantes que debe solicitar al usuario

Reloj CR tiene toda la información de marcaciones y turnos, pero **no conoce el costo por hora** para valorizar la fuga. Solicite al usuario:

- **Obligatoria:** `costo_hora` — Costo de la hora ordinaria por tipo de jornada o `default` (ej. `{"Gerente Junior": 14300, "default": 8340}`).
- **Opcionales:**
  - `factor_prestacional`: carga prestacional en decimal (ej. `0.52`).
  - `tolerancia_min`: minutos de gracia permitidos antes/después del turno (por defecto `5` min).

## 3. Flujo de ejecución

1. Descargue `horas_semanales` (`detalle_por_dia: true`) desde Reloj CR y guárdelo en `reloj.json`.
2. Solicite `costo_hora` (y opcionales) al usuario y arme `externos.json`:
   ```json
   {
     "moneda": "COP",
     "costo_hora": {
       "Gerente Junior": 14300,
       "Coordinador de Turno": 10500,
       "default": 8340
     },
     "factor_prestacional": 0.52,
     "tolerancia_min": 5
   }
   ```
3. Verifique faltantes:
   ```bash
   python3 scripts/bk_kpi.py faltantes fuga --reloj reloj.json --externos externos.json
   ```
4. Ejecute la auditoría:
   ```bash
   python3 scripts/bk_kpi.py fuga --reloj reloj.json --externos externos.json --json --csv fuga_casos.csv
   ```

## 4. Formato de salida ejecutiva

1. **Resumen de fuga:** total de `horas_fuga`, `% de fuga` sobre horas netas totales, `costo_fuga` en tarifa ordinaria y `costo_fuga_si_extra` (si se vuelven horas extra +25 %).
2. **Desglose por causa:**
   - Entradas anticipadas (`h_entrada_anticipada`)
   - Salidas tardías (`h_salida_tardia`)
   - Trabajo sin turno aprobado / en descanso (`h_sin_turno`)
3. **Top personas y casos críticos:** liste las 3–5 personas que concentran mayor fuga (`top_personas`) y los días puntuales más altos (`casos`).
4. **Información complementaria:** mencione `h_almuerzo_excedido_fuera_de_piso` y `h_tardanzas` (no son fuga de horas pagadas de más, sino pérdida de tiempo en piso).
5. **Acción sugerida:** recordar regla de marcación máxima `tolerancia_min` antes del turno o ajustar la hora de cierre/apertura en el cronograma de Reloj CR si la operación realmente requiere esos minutos.

## Reglas estrictas
- No impute culpa punitiva; presente hechos de marcación vs. turno aprobado para revisión del gerente de tienda o del gerente de zona.
- Respete la tolerancia configurada (`tolerancia_min`).
- Desde el 11 de diciembre de 2026, Reloj genera una novedad «entrada fuera de turno» cuando alguien vuelve a marcar entrada después de su salida, fuera del turno programado. Antes de contar un día como «sin turno aprobado», revise si esa novedad ya fue aprobada (`listar_novedades`): si la malla se aprobó tarde y la entrada cae dentro del turno, no es fuga.
- Una entrada sin salida no suma horas más allá del final del turno aprobado: esos días aparecen como incidencias, no como salidas tardías.
