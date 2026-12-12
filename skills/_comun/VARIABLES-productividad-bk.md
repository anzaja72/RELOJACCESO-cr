# Mapa de variables: Reloj CR (MCP) vs. variables externas por KPI

Las 9 skills de productividad para Burger King separan estrictamente los datos en dos fuentes:

1. **Lo que ya tiene Reloj CR (se descarga vía MCP):**
   - `listar_sedes`: tiendas accesibles, código y ciudad.
   - `horas_semanales` (con `detalle_por_dia: true`): horas programadas, horas netas trabajadas (sin almuerzo), entrada, salida a almuerzo, regreso, salida, turno aprobado, tardanzas, almuerzo excedido, incidencias de marcación y tipo de jornada (`Gerente Junior`, `Coordinador de Turno`, `Empleado General Tiempo Completo`, `Medio Tiempo Jornada Variable`, `AMIGO BK`).
   - `horas_nomina`: corte de un período (máx. 31 días) con horas clasificadas por categoría legal colombiana (`ord_dia`, `ord_noche`, `ord_dom_dia`, `ord_dom_noche`, `ord_fest_dia`, `ord_fest_noche`, `ext_dia`, `ext_noche`, `ext_dom_dia`, `ext_dom_noche`, `ext_fest_dia`, `ext_fest_noche`).
   - `ver_cronograma`: turnos programados y responsables de turno (cuando se requiere revisar programación o cobertura).

   > **Seguridad de Reloj CR:** Por diseño del servidor MCP (`mcp/tools.mjs`), Reloj CR **nunca expone salarios, valor de hora, ventas ni costos** hacia el modelo. Por eso todas las variables financieras y de POS se solicitan al usuario al ejecutar cada skill.

2. **Lo que falta en Reloj CR (lo solicita cada skill al usuario):**

| Skill / KPI | Subcomando | Datos de Reloj CR (MCP) | Variables faltantes que solicita al usuario |
| --- | --- | --- | --- |
| `bk-kpi-splh` | `splh` | `horas_semanales` (`detalle_por_dia: true`) | `ventas_dia` (POS, sin IVA), opcional `meta_splh` |
| `bk-kpi-tplh` | `tplh` | `horas_semanales` (`detalle_por_dia: true`) | `transacciones_dia` (tickets POS), opcional `ventas_dia`, `meta_tplh` |
| `bk-kpi-labor-pct` | `labor` | `horas_nomina` (+ `horas_semanales` para diario) | `ventas_dia`, `costo_hora` (o `costo_laboral`), opcional `factor_prestacional`, `meta_labor_pct` |
| `bk-kpi-horas-ideales` | `ideal` | `horas_semanales` (`detalle_por_dia: true`) | `ventas_dia` (o `ventas_hora`), `meta_splh` o `guia_despliegue`, opcional `costo_hora`, `horas_fijas_dia` |
| `bk-kpi-cobertura-franja` | `franja` | `horas_semanales` (`detalle_por_dia: true`) | `ventas_hora` (reporte horario POS), `meta_splh` o `guia_despliegue`, opcional `minimo_personas`, `tolerancia_personas` |
| `bk-kpi-fuga-horas` | `fuga` | `horas_semanales` (`detalle_por_dia: true`) | `costo_hora`, opcional `factor_prestacional`, `tolerancia_min` (defecto 5 min) |
| `bk-kpi-puente-variacion` | `puente` | `horas_semanales` (`detalle_por_dia: true`) | `ventas_dia`, `plan_ventas`, `costo_hora` (o `costo_laboral`), `costo_hora_plan`, opcional `plan_horas`, `plan_horas_fijas` |
| `bk-kpi-punto-equilibrio` | `equilibrio` | `horas_semanales` (`detalle_por_dia: true`) | `costo_hora`, `margen_variable_pct` (o `food_cost_pct` + `otros_variables_pct`), opcional `ventas_hora`, `meta_labor_pct`, `costos_fijos_mes` |
| `bk-kpi-costo-primo` | `primo` | `horas_nomina` (o `horas_semanales`) | `ventas_dia`, `costo_hora` (o `costo_laboral`), `costo_insumos` (o `food_cost_pct`), opcional `domicilios` (`ventas`, `comision_pct`), `meta_costo_primo_pct` |

## Uso en Claude y ChatGPT

1. Conecte el servidor MCP de Reloj CR (`https://timermcp.leia-softwarelab.tech/mcp`) con su usuario en **Claude** o **ChatGPT** (Modo desarrollador / Conectores).
2. Suba los paquetes de skills deseados desde `skills-productividad-bk/paquetes/`:
   - En **Claude**: archivos `.skill` (o `.zip`) en *Settings → Capabilities / Skills*.
   - En **ChatGPT**: archivos `.zip` en *Skills → Add (+) → Upload from your computer*.
3. Cada paquete es **100 % autocontenido**: incluye su `SKILL.md` y su copia de `scripts/bk_kpi.py` (Python 3.9+, sin dependencias externas).
