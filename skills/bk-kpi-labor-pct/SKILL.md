---
name: bk-kpi-labor-pct
description: Calcula el Labor % (costo laboral sobre ventas) real de tiendas Burger King con los recargos nocturnos (desde 19:00), dominicales/festivos (Ley 2466 de 2025) y horas extra de Reloj CR (MCP), más las ventas y tarifas por cargo. Úsela siempre que pregunten por porcentaje de nómina, Labor %, sobrecosto laboral contra presupuesto o impacto de extras y recargos en ventas.
---

# KPI: Labor % · Costo laboral sobre ventas (Burger King + Reloj CR)

Calcula el porcentaje de las ventas que absorbe la nómina operativa, incorporando las horas por categoría legal colombiana que entrega Reloj CR:

$$\text{Labor \%} = \frac{\text{Costo laboral cargado (con recargos, extras y carga prestacional)}}{\text{Ventas netas}}$$

> Basada en *qsr-labor-leak-auditor* y *daily-pulse*, con clasificación legal colombiana (`horas_nomina` de Reloj CR, Ley 2466 de 2025).

## 1. Datos que descarga automáticamente de Reloj CR (MCP)

Use el conector **Reloj CR**:
- `horas_nomina` para el período (`desde` y `hasta`, máx. 31 días). Entrega horas por empleado y categoría (`ord_dia`, `ord_noche`, `ord_dom_dia`, `ord_dom_noche`, `ord_fest_dia`, `ord_fest_noche`, `ext_dia`, `ext_noche`, `ext_dom_dia`, `ext_dom_noche`, `ext_fest_dia`, `ext_fest_noche`).
- `horas_semanales` con `detalle_por_dia: true` para las semanas del período (permite el desglose diario estimado).

> **Nota:** Si el usuario solo tiene `horas_semanales`, el script estima el costo sin recargos y lo advierte explícitamente. Siempre prefiera incluir `horas_nomina`.

## 2. Variables faltantes que debe solicitar al usuario

Reloj CR **nunca expone salarios ni ventas** por política de privacidad del MCP. Solicite al usuario:

- **Obligatoria 1:** `ventas_dia` (por día `{"AAAA-MM-DD": valor}` o total numérico del período) — Ventas netas del POS (sin IVA).
- **Obligatoria 2:** `costo_hora` (costo de la hora ordinaria sin carga prestacional, por tipo de jornada o `default`) **o** `costo_laboral` (total pagado de nómina del período si ya lo tiene liquidado).
  - Referencia para ayudar al usuario si solo tiene el salario mensual: `costo_hora = salario_mensual ÷ horas_mes` (en Colombia con jornada de 42 h/semana ≈ `salario ÷ 210`).
- **Opcionales (muy recomendadas):**
  - `factor_prestacional`: carga prestacional/parafiscales/seguridad social en decimal (ej. `0.52` = 52 %). Si se omite y usó `costo_hora`, asume `0` y debe advertirlo.
  - `meta_labor_pct`: presupuesto o meta de Labor % en decimal (ej. `0.14` = 14 %).
  - `factores_recargo`: solo si la empresa tiene pactos distintos a la ley colombiana vigente.

## 3. Flujo de ejecución

1. Descargue `horas_nomina` (y `horas_semanales` con `detalle_por_dia: true`) desde Reloj CR y guárdelos en `reloj.json` como `{"horas_semanales": [...], "horas_nomina": {...}}`.
2. Solicite al usuario las variables faltantes y arme `externos.json`:
   ```json
   {
     "moneda": "COP",
     "tiendas": {
       "Buenavista": {
         "ventas_dia": { "2026-11-16": 7800000, "2026-11-17": 7250000 }
       }
     },
     "costo_hora": {
       "Gerente Junior": 14300,
       "Coordinador de Turno": 10500,
       "default": 8340
     },
     "factor_prestacional": 0.52,
     "meta_labor_pct": 0.14
   }
   ```
3. Valide faltantes:
   ```bash
   python3 scripts/bk_kpi.py faltantes labor --reloj reloj.json --externos externos.json
   ```
4. Calcule el KPI:
   ```bash
   python3 scripts/bk_kpi.py labor --reloj reloj.json --externos externos.json --json --csv labor_diario.csv
   ```

## 4. Formato de salida ejecutiva (estilo móvil, 10 segundos)

1. **Estado:** ✅ en meta, ⚠️ +1 a +2 pp sobre meta, 🔴 > +2 pp sobre meta.
2. **Cifra clave:** `Labor %` real vs. `meta_labor_pct`, costo laboral total, ventas totales y **sobrecosto/ahorro en pesos** (`sobrecosto_vs_meta`).
3. **Peso de recargos y extras:** total de horas extra, `% horas extra` sobre el total y cuánto dinero costaron los recargos y extras (`costo_recargos_y_extras`).
4. **Siguiente paso:**
   - Si el desvío viene de recargos/extras altos, recomiende `bk-kpi-fuga-horas` o revisar programación nocturna/dominical.
   - Si no queda claro si el Labor % subió por caída de ventas o exceso de horas, recomiende `bk-kpi-puente-variacion`.

## Reglas estrictas
- Nunca pida ni muestre cédulas o salarios individuales por nombre en el chat: trabaje con costo por `tipo_jornada` o `default`.
- Indique siempre la `fuente_costo` reportada por el script (si incluyó recargos de `horas_nomina` o si fue estimado sin recargos).

## Calidad de datos de Reloj CR (corte de nómina)
- `horas_nomina` solo responde con el usuario de RR. HH. o del superadmin. Con otro perfil (gerente de zona o de tienda), use `horas_semanales` y diga que el costo es estimado sin recargos.
- Desde el 11 de diciembre de 2026, una entrada sin salida no suma horas hasta la siguiente marca: el tramo se corta al final del turno aprobado de ese día y, sin turno aprobado, no suma. Un corte de `horas_nomina` sacado antes de esa fecha con salidas faltantes puede traer horas extra infladas: vuelva a descargarlo antes de calcular.
- Si un empleado tiene `incidencias_de_marcacion` o `ausencias_por_revisar`, advierta que su costo puede estar incompleto hasta que el gerente corrija las marcas.
