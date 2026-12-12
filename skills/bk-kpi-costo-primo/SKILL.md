---
name: bk-kpi-costo-primo
description: Calcula el Costo Primo % (insumos/food cost + costo laboral real de Reloj CR sobre ventas) e incluye el impacto de las comisiones de aplicaciones de domicilio (Rappi, Uber Eats, DiDi Food) en tiendas Burger King. Úsela cuando pregunten por costo primo, prime cost, rentabilidad operativa combinada de comida y nómina, o efecto de los domicilios en el margen de tienda.
---

# KPI: Costo Primo % (Burger King + Reloj CR)

Mide los dos grandes costos controlables de un restaurante de comida rápida juntos — **insumos (COGS) + nómina operativa** — y muestra cuánto se encarece el costo primo al sumar comisiones de plataformas de domicilio:

$$\text{Costo Primo \%} = \frac{\text{Costo de insumos} + \text{Costo laboral cargado}}{\text{Ventas netas}}$$

> Basada en *restaurant-ops-analyzer* y *food-cost-restaurante*, combinada con las horas por categoría legal (`horas_nomina`) de Reloj CR.

## 1. Datos que descarga automáticamente de Reloj CR (MCP)

Use el conector **Reloj CR**:
- `horas_nomina` para el período (`desde` y `hasta`, máx. 31 días) — permite calcular el costo laboral exacto con recargos nocturnos (desde 19:00), dominicales/festivos (Ley 2466) y extras.
- (Si solo tiene semanas sueltas, `horas_semanales` con `detalle_por_dia: true`, advirtiendo que es sin recargos).

## 2. Variables faltantes que debe solicitar al usuario

Reloj CR no tiene ventas, salarios ni inventarios. Solicite al usuario:

- **Obligatoria 1:** `ventas_dia` — Ventas netas totales del período (sin IVA).
- **Obligatoria 2:** `costo_hora` (con `factor_prestacional`) **o** `costo_laboral` del período.
- **Obligatoria 3:** `costo_insumos` (inventario inicial + compras − inventario final del período) **o** `food_cost_pct` (en decimal, ej. `0.31` = 31 %).
- **Opcionales (muy recomendadas en BK):**
  - `domicilios`: `{"ventas": monto_canal_apps, "comision_pct": 0.25}` — para calcular el **Costo Primo con comisiones**.
  - `meta_costo_primo_pct`: meta de costo primo de la tienda (en QSR suele ubicarse alrededor de `0.48`–`0.55` según estructura de rentas y canal).

## 3. Flujo de ejecución

1. Descargue `horas_nomina` desde Reloj CR y guárdelo en `reloj.json` (como `{"horas_nomina": {...}}`).
2. Solicite las variables faltantes y arme `externos.json`:
   ```json
   {
     "moneda": "COP",
     "tiendas": {
       "Buenavista": {
         "ventas_dia": { "2026-11-16": 7800000, "2026-11-17": 7250000 }
       }
     },
     "costo_hora": { "Gerente Junior": 14300, "default": 8340 },
     "factor_prestacional": 0.52,
     "food_cost_pct": 0.31,
     "domicilios": { "ventas": 9500000, "comision_pct": 0.25 },
     "meta_costo_primo_pct": 0.48
   }
   ```
3. Verifique faltantes:
   ```bash
   python3 scripts/bk_kpi.py faltantes primo --reloj reloj.json --externos externos.json
   ```
4. Ejecute el cálculo:
   ```bash
   python3 scripts/bk_kpi.py primo --reloj reloj.json --externos externos.json --json --csv primo_resumen.csv
   ```

## 4. Formato de salida ejecutiva

1. **Desglose de Costo Primo:**
   - `Food Cost %` + `Labor %` = **`Costo Primo %`** (en `%` y en dinero).
   - Comparación contra `meta_costo_primo_pct` (si fue informada).
2. **Impacto de domicilios (si se informó `domicilios`):**
   - Comisión pagada a apps (`comision_domicilios`) y `Costo Primo % con comisiones`.
3. **Diagnóstico de palanca:** indique cuál componente pesa más en la desviación (insumos vs. nómina vs. comisiones de apps) y qué skill correr para profundizar (`bk-kpi-labor-pct` o `bk-kpi-puente-variacion`).

## Reglas estrictas
- Aclare siempre que el costo primo **no incluye** arriendo, servicios públicos, regalías ni mantenimiento.
- Nunca estime comisiones de apps: use únicamente la tarifa contractual informada por el usuario.

## Calidad de datos de Reloj CR (corte de nómina)
- `horas_nomina` solo responde con el usuario de RR. HH. o del superadmin. Con otro perfil (gerente de zona o de tienda), use `horas_semanales` y diga que el costo es estimado sin recargos.
- Desde el 11 de diciembre de 2026, una entrada sin salida no suma horas hasta la siguiente marca: el tramo se corta al final del turno aprobado de ese día y, sin turno aprobado, no suma. Un corte de `horas_nomina` sacado antes de esa fecha con salidas faltantes puede traer horas extra infladas: vuelva a descargarlo antes de calcular.
- Si un empleado tiene `incidencias_de_marcacion` o `ausencias_por_revisar`, advierta que su costo puede estar incompleto hasta que el gerente corrija las marcas.
